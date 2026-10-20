// THE SETTINGS PAGE'S OWN SCRIPT, and it is two lines: the panel does the work and the page says which
// session it is about, which here is none. A MODULE now (2026-10-15); the third line was the poll, and it is
// deleted (2026-10-20, below).
import { panelFirstPaint, refreshPanel } from "../panel.js";

// THE SAME LIST AS EVERY OTHER PAGE. PANEL_JS defines the renderer, the poll and the chrome, and starts
// none of them: each page calls them with its OWN current session id, and this page has no session, so
// it passes null - the home page calls the same three. WITHOUT THEM THIS SIDEBAR IS THE NEW-SESSION LINK
// AND AN EMPTY #wslist: the markup is the home page's, but the answer the server embedded is never
// painted and never refreshed, which is exactly what 'no session list here' looks like.
panelFirstPaint(null);
refreshPanel(null);
// **AND NO TIMER HERE** (2026-10-20, card t20261020-015916-ab90). This page started the panel's three-second
// poll, and it is DELETED rather than converted, in Xiaohu's own words: '换模型不需要轮询,就是一个正常页面
// 就行,不用那么实时'. This is a FORM: a nudge, or a re-read on the way back to the tab, would be machinery kept
// alive for a page nobody watches -- and the events a person causes here are the ones that matter, every one
// of them already wired and none of them a clock: the load above reads, every SAVE re-reads from inside the
// panel itself (a rename, a status change and a model change each end in refreshPanel - PANEL_JS), and a
// navigation is a document load, which is the line above again.
//
// THE TWO CALLS ABOVE ARE NOT THE TIMER, AND THEY STAY. The comment above them is about exactly this: without
// them this sidebar is the new-session link and an empty #wslist. WHAT THE TIMER BOUGHT, measured in Chrome
// for this card: the sidebar paints its one row here and the tick moved it to two -- so the list on this page
// is real and the poll did refresh it, and what it cost was a second copy of a list this page is not about,
// three seconds apart, for as long as the tab stayed open.
