import RFB from "../node_modules/@novnc/novnc/core/rfb.js";
import { releaseCapture } from "../node_modules/@novnc/novnc/core/util/events.js";

// noVNC 1.7 keeps an offered clipboard until the server requests it. Its
// public viewOnly switch suppresses replies but leaves that text in memory.
// Keep the version-specific cleanup and capability checks here.
export class PiViewer extends RFB {
  constructor(...args) {
    super(...args);
    // noVNC handles window blur, but toolbar focus also takes keyup away from the canvas.
    this._canvas.addEventListener("blur", () => this._keyboard._allKeysUp());
  }

  _isSupportedSecurityType(type) {
    return type === 2;
  }

  _handleServerCutText() {
    // noVNC 1.7 skips the Provide flags in view-only mode but leaves
    // the compressed body to be misread as the next screen update.
    const sock = this._sock;
    if (this.viewOnly && sock.rQlen() >= 11) {
      const header = sock.rQpeekBytes(11, false);
      const length = new DataView(header.buffer, header.byteOffset, 11).getInt32(3);
      if (length <= -4 && header[7] === 16) {
        if (sock.rQwait("clipboard payload", 7 - length, 1)) return false;
        sock.rQskipBytes(7 - length);
        return true;
      }
    }
    return super._handleServerCutText();
  }

  control(on) {
    this._rfbCredentials = {};
    this._clipboardText = null;
    clearTimeout(this._mouseMoveTimer);
    this._mouseMoveTimer = null;
    // A modal canvas can receive mouseup before noVNC’s capture overlay sees it.
    if (document.captureElement === this._canvas) releaseCapture();
    this._mouseButtonMask = 0;
    if (!this.viewOnly) this._keyboard.ungrab();
    this.viewOnly = !on;
    this.focusOnClick = on;
    if (on) this.focus({ preventScroll: true });
    else this.blur();
  }

  paste(text, focused) {
    const actions = this._clipboardServerCapabilitiesActions;
    const extended = this._clipboardServerCapabilitiesFormats[1] && actions[1 << 27];
    if (extended && !actions[1 << 28])
      return "The Pi didn’t offer text transfer. Nothing was sent.";
    if (!extended && /[^\u0000-\u00ff]/.test(text))
      return "This Pi clipboard only supports Latin-1. Nothing was sent. Copy compatible text and try again.";
    this.clipboardPasteFrom(text);
    this.focus({ preventScroll: true });
    if (!extended || !focused)
      return "Text sent to Pi’s clipboard. Click the field on Pi and press Ctrl+V once, or Ctrl+Shift+V in a terminal.";

    // TigerVNC takes ownership on the clipboard announcement. The shortcut
    // follows on that same connection. Never retry it or send an Enter.
    this.sendKey(0xffe3, "ControlLeft", true);
    this.sendKey(0x76, "KeyV", true);
    this.sendKey(0x76, "KeyV", false);
    this.sendKey(0xffe3, "ControlLeft", false);
    return "Sent Ctrl+V once. If the field stayed empty, use the app’s Paste menu or Ctrl+Shift+V in a terminal.";
  }
}
