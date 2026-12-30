/**
 * Client half of the @local/sidebar-restart bundle.
 *
 * Adds a "重启" row to the LEFT sidebar navigation list via the
 * `sidebar.panellist` slot (the same slot used by Purge / 上下文洞察 /
 * WorkBuddy). Clicking the row selects the `main` panel keyed by
 * PANEL_ID, whose component immediately POSTs to the Host webServer
 * route `/dsh-restart-request` (same-origin: the page is served by the
 * Host webServer at 127.0.0.1:PORT). The Host handler writes the restart
 * marker; Electron main (@local/sidebar-restart-main-ext) watches it and
 * relaunches the app.
 *
 * Registration model:
 *   1. `sidebar.panellist` list slot with { id, order, label } → nav row
 *      + `sidebar.panel.icon` factory glyph rendered by the sidebar.
 *   2. `main` keyed slot with key = PANEL_ID → page shown on row click;
 *      triggers the restart POST on mount with error/retry feedback.
 *   3. Plugin locale dictionary registered under NS and bound with t().
 */
window.__ModuleLoader__.load({
  id: "@local/sidebar-restart",
  factory(require) {
    const React = require("react");
    const h = React.createElement;

    const PANEL_ID = "sidebar-restart";
    const NS = "sidebarRestart";
    const ROUTE = "/dsh-restart-request";

    function RestartGlyph(props) {
      const size = typeof props?.size === "number" && props.size > 0 ? props.size : 16;
      return h("svg", {
        width: size, height: size, viewBox: "0 0 24 24",
        fill: "none", stroke: "currentColor", "stroke-width": 2,
        "stroke-linecap": "round", "stroke-linejoin": "round",
        "aria-hidden": "true",
      },
        h("path", { d: "M21 12a9 9 0 1 1-3.2-6.9" }),
        h("polyline", { points: "21 3 21 9 15 9" }),
      );
    }

    function RestartPage({ t }) {
      const [state, setState] = React.useState("requesting");
      const [message, setMessage] = React.useState(null);
      const fired = React.useRef(false);

      const trigger = React.useCallback(async () => {
        setState("requesting");
        setMessage(null);
        try {
          const response = await fetch(ROUTE, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ reason: "sidebar-restart-button" }),
          });
          const payload = await response.json().catch(() => ({}));
          if (response.ok && payload.accepted) {
            setState("accepted");
            setMessage(t("page.accepted"));
          } else {
            setState("error");
            setMessage(payload.error ?? `Request failed (${response.status})`);
          }
        } catch (error) {
          setState("error");
          setMessage(String(error));
        }
      }, [t]);

      React.useEffect(() => {
        if (!fired.current) {
          fired.current = true;
          trigger();
        }
      }, [trigger]);

      const busy = state === "requesting";
      return h("div", {
        style: {
          display: "flex", flexDirection: "column", gap: 10,
          padding: 24, maxWidth: 480, boxSizing: "border-box",
        },
      },
        h("h2", { style: { margin: 0, fontSize: 16 } }, t("page.title")),
        h("p", {
          style: {
            margin: 0, fontSize: 13, lineHeight: 1.6,
            color: "var(--dsw-alias-label-secondary, #888)",
          },
        }, t("page.desc")),
        message ? h("p", { style: { margin: 0, fontSize: 13 } }, message) : null,
        state === "error" ? h("button", {
          type: "button",
          onClick: trigger,
          style: {
            alignSelf: "flex-start", padding: "8px 14px",
            borderRadius: 8, border: "none", cursor: "pointer",
            background: "var(--dsw-alias-interactive-bg, #247bbf)",
            color: "#fff", fontSize: 13,
          },
        }, t("page.retry")) : null,
      );
    }

    return {
      inject: ["slots", "locale"],
      apply(ctx) {
        // Inline dictionaries: the client module loader's require() only resolves
        // materialized package factories and ./client.*.js chunks — JSON files are
        // not loadable from a client bundle.
        ctx.effect(() => ctx.locale.register(NS, {
          en: {
            "nav.label": "Restart",
            "page.title": "Restart DSH",
            "page.desc": "This will restart DeepSeek Harness.",
            "page.accepted": "Restart requested. DSH will relaunch shortly.",
            "page.retry": "Retry",
          },
          zh: {
            "nav.label": "重启",
            "page.title": "重启 DSH",
            "page.desc": "将重新启动 DeepSeek Harness。",
            "page.accepted": "已请求重启，DSH 即将重新启动。",
            "page.retry": "重试",
          },
        }), "sidebar-restart: locale");
        const t = ctx.locale.bind(NS);

        const disposeRow = ctx.slots.inject("sidebar.panellist", () =>
          ctx.slots.register({
            name: "sidebar.panellist",
            id: PANEL_ID,
            order: 40,
            label: () => t("nav.label"),
            locale: NS,
            inject: () => ({ t }),
          }, RestartGlyph),
        );

        const disposePage = ctx.slots.inject("main", () =>
          ctx.slots.register({
            name: "main",
            key: PANEL_ID,
            locale: NS,
            inject: () => ({ t }),
          }, RestartPage),
        );

        ctx.effect(() => () => {
          disposePage();
          disposeRow();
        }, "sidebar-restart: nav row");
      },
    };
  },
});
