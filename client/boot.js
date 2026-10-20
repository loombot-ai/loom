// THE TWO VALUES THE SERVER WRITES INTO THE DOCUMENT, read once, by every module that wants them.
//
// `loomd/page_boot.ts` writes `var PANEL_BOOT = ...;` and `var PROVIDER_BOOT = ...;` into a small script
// AHEAD of the page's script (`loomd/page_assets.ts` `servedPage`), because they differ for every load:
// the session rows for the panel's first paint, and the model's state. They are GLOBALS, so no module
// can declare them -- a file that did would overwrite what the page wrote, which is what
// `withoutBootLines` used to have to undo by cutting the line out of the assembled text.
//
// `typeof` rather than a bare read: the fake-DOM rigs run these bytes with no document around them, and
// null is exactly the state they simulate -- a page served straight out of its own module, where the
// panel arrives with the first read and the model section has nothing to draw.
//
// The names are left FREE for the gate's benefit as much as for the rig's: `loomd/page_script_names.ts`
// is told a page provides them (it is the same list that says the session page provides `katex`), so a
// module reading one is a reference the gate counts rather than a name nothing declares.
export const panelBoot = typeof PANEL_BOOT === "undefined" ? null : PANEL_BOOT;
export const providerBoot = typeof PROVIDER_BOOT === "undefined" ? null : PROVIDER_BOOT;
