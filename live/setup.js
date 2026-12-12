/* Runs before the viewer module: picks the relay URL (saved in this browser, or the local default)
   and wires the relay settings form. */
(function () {
  var KEY = "vizLiveRelay";
  var DEFAULT_RELAY = "http://127.0.0.1:4545";
  var saved = null;
  try { saved = localStorage.getItem(KEY); } catch (e) { saved = null; }
  var relay = saved && /^https?:\/\/[\w.\-:[\]]+\/?$/.test(saved) ? saved : DEFAULT_RELAY;
  document.documentElement.dataset.relay = relay;

  document.addEventListener("DOMContentLoaded", function () {
    var form = document.getElementById("relay-form");
    var input = document.getElementById("relay-url");
    var error = document.getElementById("relay-error");
    input.value = relay;
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var value = input.value.trim().replace(/\/$/, "");
      if (!/^https?:\/\/[\w.\-:[\]]+$/.test(value)) {
        error.textContent = "Type a URL such as http://127.0.0.1:4545.";
        input.setAttribute("aria-invalid", "true");
        return;
      }
      try { localStorage.setItem(KEY, value); } catch (e) { /* private mode: use it for this visit only */ }
      location.reload();
    });
    document.querySelectorAll("[data-copy]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        navigator.clipboard.writeText(btn.getAttribute("data-copy")).then(function () {
          btn.textContent = "Copied";
          setTimeout(function () { btn.textContent = "Copy"; }, 1500);
        });
      });
    });
  });
})();
