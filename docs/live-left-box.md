# Live board: "Left the company — shifts to cover"

> **Only open shifts, and a Hide button (2026-11-28, card #3195 — Misty's idea #1704).** The box at the top of the
> Live board's week grid (and the phone's day view) lists a driver who left only while they still leave a shift to
> cover: a day **from today on**, on a day they're gone, that is still open — `lib/inactive.js openLeftShift`:
> the shift the board's "left the company" took off (the mark's `was`) while that day is still short (a backup:
> `backup_filled < backup`, else `routes_filled < routes` — once someone is given it, it's covered), or a shift still
> on the schedule under them. Past days and covered shifts no longer keep anyone listed; such a driver is then
> hidden like any driver who left ("Show drivers who left" brings the row back). The board's `left` field is the
> weekday they stop on ('Fri'); `goneOn` now turns it into that week's date (it was compared as a date and never
> matched).
>
> **Hide / Show** on the box's header (`live/left-hide.js`, the `alert-hide.js` pattern): display only, nothing in
> Firestore. Kept on this device per login — localStorage `sb-live-hide-left:<uid>` =
> `{hidden: true, keys: [sorted 'name|date' of the open shifts shown when hidden]}`; the week grid and the phone's
> day view share it. Hidden, the box is one line: "Left the company — N shifts to cover ▸" (N = open shifts, not
> people). A shift that wasn't in `keys` (someone new left, a new open shift) keeps it folded but adds an orange
> "+N new" chip; Show clears it. Signed out (no uid) = nothing remembered, shown.
> Test: `node tests/left_hide_test.mjs` (with `inactive_test.mjs`, `left_midweek_test.mjs`, `alert_hide_test.mjs`).
