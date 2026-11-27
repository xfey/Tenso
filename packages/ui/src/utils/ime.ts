/** WebKit may finish composition before keydown but keep the IME keyCode (229). */
export function isImeEvent(event: { isComposing?: boolean; keyCode?: number }): boolean {
  return event.isComposing === true || event.keyCode === 229;
}
