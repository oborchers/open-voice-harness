/**
 * Whether the last input was a finger (a pen can hover, so it is not counted). A screen has no
 * pointer to leave, so a tooltip that opens from focus after a touch (focus handed back after a
 * menu, dialog or page closes) would never close. Any key press or mouse pointer ends the touch
 * state.
 */
let touched = false;

/** Follow the input of one document. The app does this when it mounts. */
export function watchInput(page: Document): void {
  page.addEventListener(
    'pointerdown',
    (event) => {
      touched = event.pointerType === 'touch';
    },
    true,
  );
  page.addEventListener(
    'keydown',
    () => {
      touched = false;
    },
    true,
  );
}

export function lastInputWasTouch(): boolean {
  return touched;
}
