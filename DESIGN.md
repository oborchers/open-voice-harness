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

### Model choice

One settings icon (sliders) sits in the same place on every screen: the start page, a conversation and a call. A small mark on it shows what the next input uses: waves for the call, "T" for text. One tap opens one panel.

- The panel has a **Call** section (voice model, thinking) and a **Text** section (text model, thinking). The section that the next input uses is open. The other is one line with its current choice and opens on a tap. A section whose own list failed stays open.
- The scope of a section is one short line: "Applies to the next call", "Applies to the next answer", "Applies to the next message".
- A model is shown by its list label ("GPT-6 Luna"). Its ID appears only while the list cannot name it.
- Loading and failure are one component, `CatalogStatus`: "Loading models…", or "Couldn’t load the model list. Your current choice stays in effect." with the single button "Try again". The current model and thinking level stay visible.
- The right end of the input row has one action in one place: a stop square while a text reply runs ("Stop message"), the send arrow when there is content, the call icon ("Start call") when there is none and no call runs.
- Attaching a file switches the mark to "T". There is no sentence that explains it.
- The call bar keeps its own buttons and does not hold model choices.
