fetch("/api/config")
  .then((r) => r.json())
  .then((config) => {
    if (!config.turnstileSiteKey) return;
    const api = document.createElement("script");
    api.src =
      "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    api.onload = () =>
      window.turnstile.render("#challenge", {
        sitekey: config.turnstileSiteKey,
        size: "flexible",
        callback: (token) =>
          parent.postMessage({ turnstileToken: token }, location.origin),
        "expired-callback": () =>
          parent.postMessage({ turnstileToken: "" }, location.origin),
      });
    document.head.append(api);
  });
