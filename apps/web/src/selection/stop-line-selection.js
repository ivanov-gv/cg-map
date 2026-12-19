// Holds one line choice while a stop card is open and clears it when the selection closes.
export function createStopLineSelection() {
  let selectedLineNumber = null;
  return {
    toggle(lineNumber) {
      selectedLineNumber = selectedLineNumber === lineNumber ? null : lineNumber;
      return selectedLineNumber;
    },
    reset() {
      selectedLineNumber = null;
    }
  };
}
