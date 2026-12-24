# Searching for a driver

> **One search, and it finds the hidden people too (2026-12-24, request #3593 — Misty couldn't find Kelly Lee Barnes by
> "Kelly Barnes" on the Live board or in Driver preferences).** `public/app/lib/driver-search.js`, used by every driver
> search box: the Live board (week grid, phone day view, "Add a driver to this week", the training pair picker), a week not
> built yet, Driver preferences, the Build step's pickers / trade / week grid, and the Requests page's Driver box. A new
> search box should use it too. (The "type a name" boxes with a browser list are the browser's own matching.)
>
> - `nameMatch(q, name, others)`: every word typed is somewhere in the name — any order, part of a word is enough, case
>   and accents aside. `others` = their other names (`otherNames(active)`: dispatch/lists `driverInfo` / `leftInfo`
>   aliases); all the words must be in the same name. Nothing typed = everyone.
> - `rowShown(q, name, hidden, others)`: with a search typed, the match alone decides, so someone the list hides shows;
>   nothing typed = the list exactly as before (switches, boxes, card #3195's "past shifts alone don't list someone").
>
> **Who a search adds, with their chip:**
> - *Live board*: anyone on the week who left or is inactive. While searching, the "shifts to cover" boxes are never folded
>   (their Hide / Show button is away, the saved choice stays). A phone's grid hides the name column's chips except
>   this one during a search (`.gone-chip`). Their day menu says "Amazon doesn't have … as active" instead of
>   "no longer works here" for someone only inactive.
> - *Driver preferences*: Former people, and who is inactive on Amazon (`lib/inactive.js isInactive`, amber "Inactive on
>   Amazon", tip `INACTIVE_NOTE`) — also with **Show former** on. Someone inactive with no preferences saved shows in a
>   search only and isn't in the "Show former (N)" count.
> - *A week not built yet*: only who is inactive on Amazon, never who left. Their day card has no "Lock: working this day".
> - The last two also list people off the newest published week: only `leftInfo` still knows them (`missingInactive`).
>
> Unchanged: the build leaves them out, "Who can work extra?" and "give this shift to someone else" never offer them, the
> counts on top. Searching saves nothing. Test: `node tests/driver_search_test.mjs`.
>
> **The training pair picker doesn't offer them either (card #6647).** Both directions and every group, searched or not,
> by the same day test (`goneDay`, `live-model.js pairList`). Its search only narrows that list. Pairs already on the
> schedule are unchanged.
