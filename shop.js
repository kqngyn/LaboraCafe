/* ============================================================
   Labora Cafe — shop
   The two product sections are written into shop.html by hand, so the
   copy and layout are ours. This file does three things:
     1. the image carousel in each product's media half
     2. add-to-cart, resolving each product by its Shopify handle
     3. the cart drawer, which hands off to Shopify's secure checkout
        — the only step that leaves this site

   Shopify's Buy Button SDK is not used. It drives the retired Checkout
   API, which no longer exists on this store in any API version. This
   file calls the Storefront GraphQL Cart API over plain fetch instead,
   which is also ~200KB lighter.

   The storefront access token below is meant to be public: it is read-only
   on products and can only create carts. The Admin API token is the secret
   one and must never appear in a page.

   Each button carries a data-product-handle; the product is looked up by
   that at load, so no variant id is copied by hand. The live price and
   availability then replace what is written in the HTML.
   ============================================================ */
var LABORA_SHOP = {
  domain: "fft2z0-1z.myshopify.com",
  storefrontAccessToken: "a9896cf769fa5f3469c0aac8d456e4d1",
  apiVersion: "2025-01",
};

(function () {
  "use strict";

  /* ---------- Mobile nav toggle ---------- */
  var nav = document.querySelector(".nav");
  var navToggle = document.querySelector(".nav__toggle");
  if (nav && navToggle) {
    navToggle.addEventListener("click", function () {
      var open = nav.classList.toggle("is-open");
      document.body.classList.toggle("nav-open", open);
      navToggle.setAttribute("aria-expanded", open ? "true" : "false");
      navToggle.textContent = open ? "CLOSE" : "MENU";
    });
  }

  /* ============================================================
     1. Carousels
     ============================================================ */
  Array.prototype.forEach.call(
    document.querySelectorAll(".product"),
    function (product) {
      var hero = product.querySelector(".product__hero");
      var thumbs = Array.prototype.slice.call(
        product.querySelectorAll(".product__thumb")
      );
      var prev = product.querySelector(".product__arrow--prev");
      var next = product.querySelector(".product__arrow--next");
      if (!hero || thumbs.length < 2) {
        /* a single image needs no arrows */
        if (prev) prev.hidden = true;
        if (next) next.hidden = true;
        return;
      }

      var sources = thumbs.map(function (t) {
        return t.querySelector("img").getAttribute("src");
      });
      var name = (product.querySelector(".product__name") || {}).textContent || "";
      var index = 0;

      function show(i) {
        index = (i + sources.length) % sources.length; // wrap both ways
        hero.src = sources[index];
        hero.alt = name.trim() + " — image " + (index + 1) + " of " + sources.length;
        thumbs.forEach(function (t, n) {
          t.classList.toggle("is-active", n === index);
        });
      }

      thumbs.forEach(function (t, n) {
        t.addEventListener("click", function () {
          show(n);
        });
      });
      if (prev) prev.addEventListener("click", function () { show(index - 1); });
      if (next) next.addEventListener("click", function () { show(index + 1); });

      /* arrow keys work once a thumb has been focused */
      product.addEventListener("keydown", function (e) {
        if (e.key === "ArrowLeft") show(index - 1);
        else if (e.key === "ArrowRight") show(index + 1);
      });

      /* the frames the visitor hasn't seen can wait until they might */
      sources.slice(1).forEach(function (src) {
        var pre = new Image();
        pre.src = src;
      });
    }
  );


  /* ============================================================
     2 + 3. Cart and checkout

     Shopify retired the old Checkout API, so this talks to the
     Storefront GraphQL Cart API directly over fetch. No SDK.
     ============================================================ */
  var addButtons = Array.prototype.slice.call(
    document.querySelectorAll(".product__add")
  );
  if (!addButtons.length) return;

  var cartEl = document.getElementById("cart");
  var cartItemsEl = document.getElementById("cartItems");
  var cartCountEl = document.getElementById("cartCount");
  var cartSubtotalEl = document.getElementById("cartSubtotal");
  var cartToggleEl = document.getElementById("cartToggle");
  var cartScrimEl = document.getElementById("cartScrim");
  var checkoutBtn = document.getElementById("cartCheckout");

  var CART_KEY = "laboraCartId";
  var cart = null;

  function noteFor(button, message, isError) {
    var note = button.parentNode.querySelector(".product__note");
    if (!note) return;
    note.textContent = message || "";
    note.classList.toggle("is-error", !!isError);
  }

  function disableAll(message) {
    addButtons.forEach(function (b) {
      b.disabled = true;
      noteFor(b, message);
    });
  }

  var unconfigured =
    LABORA_SHOP.domain.indexOf("YOUR-STORE") !== -1 ||
    LABORA_SHOP.storefrontAccessToken.indexOf("YOUR_") !== -1;

  if (unconfigured) {
    disableAll("Online ordering opens soon.");
    return;
  }
  if (typeof fetch !== "function" || typeof Promise !== "function") {
    disableAll("Your browser is too old for our cart. Please update it.");
    return;
  }

  /* ---------- Storefront API ---------- */
  var ENDPOINT =
    "https://" +
    LABORA_SHOP.domain +
    "/api/" +
    LABORA_SHOP.apiVersion +
    "/graphql.json";

  function gql(query, variables) {
    return fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Storefront-Access-Token": LABORA_SHOP.storefrontAccessToken,
      },
      body: JSON.stringify({ query: query, variables: variables || {} }),
    })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (body) {
        /* A GraphQL request can answer 200 and still have failed. */
        if (body.errors && body.errors.length) {
          throw new Error(body.errors[0].message);
        }
        return body.data;
      });
  }

  /* Everything the drawer needs, asked for the same way every time. */
  var CART_FIELDS =
    "id checkoutUrl totalQuantity " +
    "cost { subtotalAmount { amount currencyCode } } " +
    "lines(first: 50) { edges { node { id quantity " +
    "merchandise { ... on ProductVariant { id title " +
    "image { url altText } price { amount currencyCode } " +
    "product { title } } } } } }";

  /* userErrors are the caller's fault (a sold-out variant, a stale line id)
     and arrive alongside a 200, so they have to be checked by hand. */
  function unwrap(payload) {
    if (!payload) throw new Error("no cart");
    if (payload.userErrors && payload.userErrors.length) {
      throw new Error(payload.userErrors[0].message);
    }
    return payload.cart;
  }

  function setCart(fresh) {
    cart = fresh;
    try {
      if (fresh && fresh.id) localStorage.setItem(CART_KEY, fresh.id);
    } catch (e) {}
    renderCart();
    return fresh;
  }

  function createCart() {
    return gql(
      "mutation { cartCreate { cart { " +
        CART_FIELDS +
        " } userErrors { field message } } }"
    ).then(function (data) {
      return setCart(unwrap(data.cartCreate));
    });
  }

  function loadCart() {
    var stored = null;
    try {
      stored = localStorage.getItem(CART_KEY);
    } catch (e) {}
    if (!stored) return createCart();

    return gql(
      "query($id: ID!) { cart(id: $id) { " + CART_FIELDS + " } }",
      { id: stored }
    ).then(function (data) {
      /* Shopify returns null once a cart has been checked out or expired. */
      if (!data.cart) return createCart();
      return setCart(data.cart);
    }, createCart);
  }

  /* ---------- Money ---------- */
  function money(price) {
    if (price == null) return "";
    var amount = typeof price === "object" ? price.amount : price;
    var currency = (typeof price === "object" && price.currencyCode) || "USD";
    var n = parseFloat(amount);
    if (isNaN(n)) return "";
    try {
      return new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: currency,
      }).format(n);
    } catch (e) {
      return "$" + n.toFixed(2);
    }
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function lines() {
    if (!cart || !cart.lines || !cart.lines.edges) return [];
    return cart.lines.edges.map(function (edge) {
      return edge.node;
    });
  }

  /* ---------- Products ---------- */
  /* handle -> variant id, filled in by hydrate() below */
  var variantFor = {};

  /* Look each product up by its handle. This keeps the id format out of the
     HTML, and lets Shopify be the source of truth for price and stock so the
     page can't drift from what the customer is actually charged. */
  function hydrate() {
    return Promise.all(
      addButtons.map(function (button) {
        var handle = button.getAttribute("data-product-handle");
        if (!handle) return null;

        return gql(
          "query($handle: String!) { product(handle: $handle) { title " +
            "variants(first: 1) { edges { node { id availableForSale " +
            "price { amount currencyCode } } } } } }",
          { handle: handle }
        )
          .then(function (data) {
            var product = data.product;
            var edge =
              product && product.variants && product.variants.edges[0];
            var variant = edge && edge.node;
            if (!variant) throw new Error("no variant");

            variantFor[handle] = variant.id;

            var section = button.closest(".product");
            var priceEl = section && section.querySelector(".product__price");
            if (priceEl && variant.price) {
              priceEl.textContent = money(variant.price);
            }

            if (!variant.availableForSale) {
              button.disabled = true;
              button.textContent = "Sold out";
            }
          })
          .catch(function () {
            /* leave the price written in the HTML as the fallback */
            button.disabled = true;
            noteFor(button, "This item isn't available online yet.", true);
          });
      })
    );
  }

  /* ---------- Add / change quantity ---------- */
  function addToCart(button) {
    var handle = button.getAttribute("data-product-handle");
    var variantId = variantFor[handle];
    if (!variantId) {
      noteFor(button, "This item isn't available online yet.", true);
      return;
    }
    if (!cart) return;

    var label = button.textContent;
    button.disabled = true;
    button.textContent = "Adding…";
    noteFor(button, "");

    gql(
      "mutation($cartId: ID!, $lines: [CartLineInput!]!) { " +
        "cartLinesAdd(cartId: $cartId, lines: $lines) { cart { " +
        CART_FIELDS +
        " } userErrors { field message } } }",
      {
        cartId: cart.id,
        lines: [{ merchandiseId: variantId, quantity: 1 }],
      }
    )
      .then(function (data) {
        setCart(unwrap(data.cartLinesAdd));
        openCart();
      })
      .catch(function () {
        noteFor(button, "Couldn't add that. Please try again.", true);
      })
      .then(function () {
        button.disabled = false;
        button.textContent = label;
      });
  }

  addButtons.forEach(function (button) {
    button.addEventListener("click", function () {
      addToCart(button);
    });
  });

  function setQuantity(lineId, quantity) {
    if (!cart) return;
    var op =
      quantity > 0
        ? gql(
            "mutation($cartId: ID!, $lines: [CartLineUpdateInput!]!) { " +
              "cartLinesUpdate(cartId: $cartId, lines: $lines) { cart { " +
              CART_FIELDS +
              " } userErrors { field message } } }",
            {
              cartId: cart.id,
              lines: [{ id: lineId, quantity: quantity }],
            }
          ).then(function (data) {
            return unwrap(data.cartLinesUpdate);
          })
        : gql(
            "mutation($cartId: ID!, $lineIds: [ID!]!) { " +
              "cartLinesRemove(cartId: $cartId, lineIds: $lineIds) { cart { " +
              CART_FIELDS +
              " } userErrors { field message } } }",
            { cartId: cart.id, lineIds: [lineId] }
          ).then(function (data) {
            return unwrap(data.cartLinesRemove);
          });

    op.then(setCart).catch(function () {
      /* the line is gone or stale — re-read rather than guess */
      loadCart();
    });
  }

  /* ---------- Drawer contents ---------- */
  function renderCart() {
    if (!cartItemsEl) return;
    var items = lines();

    cartItemsEl.innerHTML = "";

    items.forEach(function (item) {
      var variant = item.merchandise || {};
      var name = (variant.product && variant.product.title) || variant.title;

      var row = el("div", "cart__item");

      var thumb = el("div", "cart__thumb");
      if (variant.image && variant.image.url) {
        var img = new Image();
        img.src = variant.image.url;
        img.alt = "";
        thumb.appendChild(img);
      }
      row.appendChild(thumb);

      var body = el("div", "cart__body");
      body.appendChild(el("p", "cart__name", name));
      if (variant.title && variant.title !== "Default Title") {
        body.appendChild(el("p", "cart__variant", variant.title));
      }

      var qty = el("div", "cart__qty");
      var minus = el("button", "cart__qty-btn", "−");
      minus.type = "button";
      minus.setAttribute("aria-label", "Decrease " + name);
      minus.addEventListener("click", function () {
        setQuantity(item.id, item.quantity - 1);
      });
      var plus = el("button", "cart__qty-btn", "+");
      plus.type = "button";
      plus.setAttribute("aria-label", "Increase " + name);
      plus.addEventListener("click", function () {
        setQuantity(item.id, item.quantity + 1);
      });
      qty.appendChild(minus);
      qty.appendChild(el("span", "cart__qty-num", String(item.quantity)));
      qty.appendChild(plus);
      body.appendChild(qty);
      row.appendChild(body);

      row.appendChild(el("span", "cart__line-price", money(variant.price)));
      cartItemsEl.appendChild(row);
    });

    if (!items.length) {
      cartItemsEl.appendChild(el("p", "cart__empty", "Your cart is empty."));
    }

    var count = (cart && cart.totalQuantity) || 0;
    if (cartCountEl) cartCountEl.textContent = String(count);
    if (cartToggleEl) cartToggleEl.hidden = count === 0;
    if (cartSubtotalEl) {
      cartSubtotalEl.textContent = money(
        cart && cart.cost && cart.cost.subtotalAmount
      );
    }
    if (checkoutBtn) checkoutBtn.disabled = !items.length;
  }

  /* ---------- Drawer ---------- */
  function openCart() {
    if (!cartEl) return;
    cartEl.classList.add("is-open");
    cartEl.setAttribute("aria-hidden", "false");
    if (cartScrimEl) cartScrimEl.hidden = false;
    document.body.classList.add("cart-open");
  }
  function closeCart() {
    if (!cartEl) return;
    cartEl.classList.remove("is-open");
    cartEl.setAttribute("aria-hidden", "true");
    if (cartScrimEl) cartScrimEl.hidden = true;
    document.body.classList.remove("cart-open");
  }

  if (cartToggleEl) cartToggleEl.addEventListener("click", openCart);
  if (cartScrimEl) cartScrimEl.addEventListener("click", closeCart);
  var cartCloseEl = document.getElementById("cartClose");
  if (cartCloseEl) cartCloseEl.addEventListener("click", closeCart);
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") closeCart();
  });

  /* ---------- Handoff to Shopify ---------- */
  if (checkoutBtn) {
    checkoutBtn.addEventListener("click", function () {
      if (!cart || !cart.checkoutUrl) return;
      checkoutBtn.disabled = true;
      checkoutBtn.textContent = "Taking you to checkout…";
      window.location.href = cart.checkoutUrl;
    });
  }

  loadCart()
    .then(hydrate)
    .catch(function () {
      disableAll("The cart couldn't load. Please refresh.");
    });
})();
