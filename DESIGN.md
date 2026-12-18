# Design

Rules for the web interface (`apps/web`). Load this file before changing UI text, controls or layout.

## Design system

### Principles

1. **Progressive disclosure.** No explanatory note appears permanently or on every action. Details live behind a menu, an expander or a details view.
2. **Notes only when they change a decision.** A note that appears every time and carries no new information is removed.
3. **Fixed positions.** Controls keep their place and do not jump with state. A control that is unavailable becomes inactive instead of disappearing.
4. **One term and one format per thing.** One format for model names, one wording per error, one button "Try again" for every retry.
5. **Mobile first.** Input is a single line. Icons with a menu replace long chips. Nothing overlaps while the keyboard is open.
6. **Dense numbers.** Totals first. Individual items only on request.

### Applying them

- Check a new screen at 390 by 844 and at 1440 by 900 in the normal, loading, error and empty state before it ships.
- A loading or error state keeps the current value visible. It never replaces a valid choice with nothing.
- Say what a choice applies to in one short label ("Call", "Text"), not in a paragraph.
