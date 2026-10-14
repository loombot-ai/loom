// THE SETTINGS PAGE'S OWN SCRIPT, and it is three lines: the panel does the work and the page says which
// session it is about, which here is none. A MODULE now (2026-10-15).
import { panelFirstPaint, refreshPanel, setPanelTimer } from "../panel.js";

// THE SAME LIST AS EVERY OTHER PAGE. PANEL_JS defines the renderer, the poll and the chrome, and starts
// none of them: each page calls them with its OWN current session id, and this page has no session, so
// it passes null - the home page calls the same three. WITHOUT THEM THIS SIDEBAR IS THE NEW-SESSION LINK
// AND AN EMPTY #wslist: the markup is the home page's, but the answer the server embedded is never
// painted and never refreshed, which is exactly what 'no session list here' looks like.
panelFirstPaint(null);
refreshPanel(null);
setPanelTimer(setInterval(function () {
  refreshPanel(null);
}, 3000));
