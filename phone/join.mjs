import { joinChat } from "../src/next-client.mjs";
import { sharedChat } from "../src/shared-chat.mjs";

const root = document.querySelector("main");

// Some mobile keyboards resize only the visual viewport, leaving the page taller.
const viewport = window.visualViewport;
function fitKeyboard() {
  if (!viewport || viewport.scale !== 1) return;
  root.style.height = viewport.height + "px";
  root.style.top = viewport.offsetTop + "px";
}
viewport?.addEventListener("resize", fitKeyboard);
viewport?.addEventListener("scroll", fitKeyboard);
fitKeyboard();

function notice(title, body) {
  root.className = "";
  root.innerHTML = '<div class="join-note"><i>Syl</i><h1></h1><p role="status"></p></div>';
  root.querySelector("h1").textContent = title;
  root.querySelector("p").textContent = body;
}

function connect() {
  const link = location.href;
  history.replaceState(null, "", "/");
  return joinChat(link);
}

const client = await connect();
if (client.error) {
  notice(client.error === "offline" ? "Computer unavailable" : "You need a new link",
    client.error === "offline"
      ? "Check Tailscale and keep Syl open on the other computer. Copy a new link if needed."
      : "Each link opens once. In Syl on the other computer, open the chat and copy a new private link.");
} else {
  const onPageHide = (event) => {
    if (!event.persisted) void client.leave();
  };
  window.addEventListener("pagehide", onPageHide);
  sharedChat(root, client, {
    disconnect() {
      window.removeEventListener("pagehide", onPageHide);
      notice("Disconnected", "The chat stays on " + client.label + ". Use a new link to open it again.");
    },
  });
}
