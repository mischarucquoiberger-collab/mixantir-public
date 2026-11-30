- The bar's rows can serve a line that is not its own (SPEC 27.5). The omnibar
  store's `attachLine({ line, rows, root })` lends the bar's engine a text
  field (Jarvis's conversation line): the bar then shows no field, chip,
  button or panel of its own, and its rows, place strip and feedback line
  render inside `rows` in a quiet look in his typography
  (`src/ui/styles/jarvis-rows.css`), at most five rows, without the rows that
  would open the chat (the line asks by itself). Under his line Enter follows
  a stricter rule than the bar's own field (`omnibarEnter.js`,
  `lineMayRunOnEnter`): a row runs only when the line names it outright, and
  the bar's field keeps its rule. The arrow keys move the choice while rows
  show; every other key, Escape and Tab among them, stays the line's. A row
  that ran empties the line and sends `mixantir:jarvis-row-ran`.
  `detachLine()` gives everything back, `fieldless` hides the bar entirely
  while no line is attached, and `resolveLine(text)` applies the same rule to
  words that were heard. The app's keyboard shortcuts now ignore a key another
  handler already took (local build, #1892).
