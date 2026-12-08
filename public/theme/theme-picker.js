/* ============================================================================
   InkFlow style picker for the shop's other apps (InkRIP, InkSign…)

   Same choices as InkFlow → My settings: Light, Dark, Midnight, Match the
   device, plus the same accent colours. The choice is saved on this computer
   (localStorage "inkflow.look") and applied before the page paints.

   Use:
     1. In <head>, after themes.css and midnight.css:
          <script src="theme-picker.js"></script>
        (load it in <head>, not deferred, so there's no flash of the wrong look)
     2. Where the setting should appear (e.g. a Settings → Appearance page):
          <div id="style-picker"></div>
          <script>InkTheme.mount(document.getElementById("style-picker"))</script>
   In React:  useEffect(() => InkTheme.mount(ref.current), [])  — mount returns
   a clean-up function.

   API:  InkTheme.get() → { theme, accent }
         InkTheme.set({ theme?, accent? })   theme: light|dark|midnight|system
         InkTheme.onChange(fn)               fn({ theme, accent, resolved })
   ============================================================================ */
(function () {
  "use strict";
  var KEY = "inkflow.look";
  var DEFAULT = { theme: "midnight", accent: "" }; // Midnight unless the person picks otherwise

  var THEMES = [
    { key: "light", label: "Light", hint: "Bright and clean", bg: "#f5f7fa", panel: "#ffffff" },
    { key: "dark", label: "Dark", hint: "Easy on the eyes", bg: "#10151f", panel: "#171d29" },
    { key: "midnight", label: "Midnight", hint: "True black, glass panels, glowing edges", bg: "#000000", panel: "#0b0f17" },
    { key: "system", label: "Match the device", hint: "Light or dark with the computer's setting", bg: "linear-gradient(135deg,#f5f7fa 50%,#10151f 50%)", panel: "transparent" },
  ];
  var ACCENTS = [
    { hex: "", name: "Ink Stop cyan (default)" },
    { hex: "#2563eb", name: "Blue" },
    { hex: "#7c3aed", name: "Violet" },
    { hex: "#db2777", name: "Magenta" },
    { hex: "#dc2626", name: "Red" },
    { hex: "#ea580c", name: "Orange" },
    { hex: "#ca8a04", name: "Gold" },
    { hex: "#16a34a", name: "Green" },
    { hex: "#0d9488", name: "Teal" },
    { hex: "#475569", name: "Slate" },
  ];

  var listeners = [];

  function read() {
    try {
      var o = JSON.parse(localStorage.getItem(KEY) || "null") || {};
      return {
        theme: THEMES.some(function (t) { return t.key === o.theme; }) ? o.theme : DEFAULT.theme,
        accent: /^#[0-9a-f]{6}$/i.test(o.accent || "") ? o.accent : "",
      };
    } catch (e) {
      return { theme: DEFAULT.theme, accent: "" };
    }
  }
  function write(look) {
    try { localStorage.setItem(KEY, JSON.stringify(look)); } catch (e) { /* private mode: still applies for this visit */ }
  }

  function hexToHsl(hex) {
    var r = parseInt(hex.slice(1, 3), 16) / 255, g = parseInt(hex.slice(3, 5), 16) / 255, b = parseInt(hex.slice(5, 7), 16) / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), h = 0, s = 0, l = (max + min) / 2;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h *= 60;
    }
    return Math.round(h) + " " + Math.round(s * 100) + "% " + Math.round(l * 100) + "%";
  }

  var media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function resolve(theme) {
    if (theme === "system") return media && media.matches ? "dark" : "light";
    return theme;
  }

  function apply(look) {
    var html = document.documentElement;
    var resolved = resolve(look.theme);
    html.classList.toggle("dark", resolved === "dark" || resolved === "midnight");
    html.classList.toggle("midnight", resolved === "midnight");
    html.setAttribute("data-theme", resolved);

    var st = document.getElementById("inkflow-accent");
    if (!st) {
      st = document.createElement("style");
      st.id = "inkflow-accent";
      (document.head || html).appendChild(st);
    }
    if (look.accent) {
      var hsl = hexToHsl(look.accent);
      // Light text on the accent for light looks; dark text for dark looks (as InkFlow does)
      st.textContent =
        ":root,.dark,.midnight{--primary:" + hsl + ";--ring:" + hsl + "}" +
        ".dark,.midnight{--primary-foreground:222 45% 8%}";
    } else {
      st.textContent = "";
    }
    listeners.forEach(function (fn) { try { fn({ theme: look.theme, accent: look.accent, resolved: resolved }); } catch (e) {} });
  }

  function set(patch) {
    var look = read();
    if (patch && patch.theme) look.theme = patch.theme;
    if (patch && "accent" in patch) look.accent = patch.accent || "";
    write(look);
    apply(look);
    return look;
  }

  // Apply right away (this script runs in <head>), and follow the device setting live.
  apply(read());
  if (media) {
    var onMedia = function () { if (read().theme === "system") apply(read()); };
    media.addEventListener ? media.addEventListener("change", onMedia) : media.addListener(onMedia);
  }
  // Another window of the same app changed it → follow along.
  window.addEventListener("storage", function (e) { if (e.key === KEY) apply(read()); });

  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    for (var k in attrs || {}) {
      if (k === "style") n.setAttribute("style", attrs[k]);
      else if (k === "text") n.textContent = attrs[k];
      else n.setAttribute(k, attrs[k]);
    }
    (kids || []).forEach(function (c) { n.appendChild(c); });
    return n;
  }

  function mount(container) {
    if (!container) return function () {};
    function render() {
      var look = read();
      var accentColor = look.accent || "#23B0D7";
      container.innerHTML = "";
      var themes = el("div", { class: "ink-picker-themes", role: "group", "aria-label": "Style" });
      THEMES.forEach(function (t) {
        var btn = el("button", { type: "button", class: "ink-theme-card", "aria-pressed": String(look.theme === t.key) }, [
          el("span", { class: "swatch", style: "display:block;background:" + t.bg + ";--sw-accent:" + accentColor }, [
            el("span", { style: "position:absolute;left:10px;right:10px;bottom:8px;height:18px;border-radius:5px;background:" + t.panel + ";border:1px solid rgba(127,127,127,.25)" }),
          ]),
          el("span", { class: "name", text: t.label }),
          el("span", { class: "hint", text: t.hint }),
        ]);
        btn.addEventListener("click", function () { set({ theme: t.key }); });
        themes.appendChild(btn);
      });
      var accents = el("div", { class: "ink-picker-accents", role: "group", "aria-label": "Accent colour" });
      ACCENTS.forEach(function (a) {
        var b = el("button", {
          type: "button", class: "ink-accent", title: a.name, "aria-label": a.name,
          "aria-pressed": String(look.accent === a.hex),
          style: "background:" + (a.hex || "#23B0D7"),
        });
        b.addEventListener("click", function () { set({ accent: a.hex }); });
        accents.appendChild(b);
      });
      container.appendChild(el("div", { class: "ink-picker" }, [
        el("div", {}, [el("h4", { text: "Style" }), themes]),
        el("div", {}, [el("h4", { text: "Accent colour" }), accents]),
      ]));
    }
    render();
    listeners.push(render);
    return function () { listeners = listeners.filter(function (f) { return f !== render; }); container.innerHTML = ""; };
  }

  window.InkTheme = {
    THEMES: THEMES.map(function (t) { return { key: t.key, label: t.label, hint: t.hint }; }),
    ACCENTS: ACCENTS,
    get: read,
    set: set,
    mount: mount,
    onChange: function (fn) { listeners.push(fn); return function () { listeners = listeners.filter(function (f) { return f !== fn; }); }; },
  };
})();
