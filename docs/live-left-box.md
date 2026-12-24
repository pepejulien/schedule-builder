# Live board: "Inactive on Amazon" and "Left the company" — shifts to cover

> **The counts box too (2026-12-24, card #6626).** Tapping a day's counts (`counts-editor.js`, Live board only):
> the "Have" column (each wave, routes in all, backups) and the "over" line leave out the same drivers, from today on
> (`live-model.js waveFills`, `skip`). The typed / saved counts and the Save check stay the week's own. Step 9 is
> unchanged.
> **And the wave buttons (card #6644):** the day menu and "Give … a shift" ('2 of 3 filled' / 'full · +1 route') and
> that picker's "(over the day's backups)" use the same counts — `openWaveFills` / `countsWithoutGone`, from today on.
> Display only. The engine (`runner.py _put_route`) still counts gone drivers, but only for the change-log line's
> "an EXTRA route (Wed is now 35/34)"; what the tap adds is the same.

> **Every count on the board leaves out gone drivers (2026-12-24, card #6587 follow-up).** The phone's day buttons
> (`day-list.js DayPills`, `goneOn` prop) and the "Who can work extra?" card's open line (`Finder`, `counted` prop)
> showed the week's raw `routes_filled` (button 6/6 over a day saying 4/6). Both now use `countsWithoutGone`, like the
> day itself and the computer's grid: from today on only, display only. A new count on the board should use it too.

> **Inactive on Amazon is its own box (2026-12-24, request #3577 — McCloy suspended, Barnes on workers' comp; both
> were shown as "Left").** `inactiveIndex` tells the two apart from what dispatch/lists already sends: a `leftInfo`
> entry **with an `endDate`** = left (`why: 'roster'`); **blank `endDate`** = off Amazon's active list, departure not
> confirmed (`why: 'amazon'`, `isInactive`). The board's own "left the company" mark (`why: 'left'`) beats 'amazon'.
> A former driver whose roster record has no end date also reads as inactive until someone fills it in.
> - 'amazon' drivers get their own box above "Left the company": **"Inactive on Amazon — shifts to cover"**, amber chip
>   "Inactive on Amazon" (`leftChip`, `leftTip`), week grid and phone day view. Never worded as "left".
> - **Hide** folds both boxes (one saved value), but an 'amazon' driver's shift **today or tomorrow** always shows
>   (`left-hide.js staysShown`): in the week grid their whole row stays; in the day view that day's box has no Hide.
> - Same for both kinds: out of the build (`goneForWeek`), out of the top counts, `openLeftShift`, never offered a
>   shift. `lastDaysInWeek` still uses real end dates only. No shift is changed and nothing is written.
> - The switch is now "Show drivers who left or are inactive".

> **Only open shifts, and a Hide button (2026-11-28, card #3195 — Misty's idea #1704).** The box at the top of the
> Live board's week grid (and the phone's day view) lists a driver who left only while they still leave a shift to
> cover: a day **from today on**, on a day they're gone, that is still open — `lib/inactive.js openLeftShift`:
> the shift the board's "left the company" took off (the mark's `was`) while that day is still short (a backup:
> `backup_filled < backup`, else `routes_filled < routes` — once someone is given it, it's covered), or a shift still
> on the schedule under them. Past days and covered shifts no longer keep anyone listed; such a driver is then
> hidden like any driver who left ("Show drivers who left or are inactive" brings the row back). The board's `left` field is the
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

> **Only a positive sign someone left (2026-12-15, Misty's idea — Week 51's new hires Jade Alina Ybarra and Jamei
> Darlene Myers sat in the box).** `lib/inactive.js inactiveIndex` used to call anyone missing from dispatch/lists
> `drivers` gone ("roster"). A new hire isn't on that list until Amazon's People export shows them ACTIVE (roster_sync
> only creates roster docs from ACTIVE rows), so new people landed in "Left the company". Now the Hub writes
> dispatch/lists `leftInfo` {name: {tid, endDate, aliases}} — the roster's role-driver people who are `former` or
> Amazon `offboarded` (discipline-engine-dashboard `dispatch_lists.py`) — and `api.js activeListOnce` hands it on as
> `left`. Off `drivers` = gone only when the name matches a `leftInfo` entry (Transporter ID; else exact name / first|last /
> alias, unless both sides have different TIDs). Not on Amazon yet, no roster record = still here. A list without
> `leftInfo` (before the Hub shipped it) keeps the old rule. The same test feeds the build (goneForWeek), the Requests
> page and "Add a driver to this week". Saved weeks are untouched — display / grouping only.
