// /app/src/lib/pos/readerPanelShared.ts
//
// What the register's panel says and offers while a card payment is out on a
// reader (CardTenderNote in PosView.tsx), in the parts the screen and its test
// share. Client-safe.
//
// A press must show it was taken: the reader's answer comes seconds later,
// with the next ask, so a button that gives no sign invites a second press.
// A second press of a test-card button after the reader has finished is
// refused by the processor ("not currently processing a transaction"), and
// the screen would show that as an error beside a payment that went exactly
// as asked.
//
// The buttons keep their words and their places whatever this says: the line
// is shown under them (see the panel), so a second press can never land on a
// different button from the first.

/** What this screen is doing about the payment out on the reader. */
export interface ReaderPanelState {
  /** A press that is still on its way to the server. */
  busy?: "presenting" | "cancelling";
  /** A test card was presented: the reader's answer comes with the next ask. */
  presented?: boolean;
}

export interface ReaderPanelSays {
  /** What is happening, under the buttons; null while only waiting for the card. */
  line: string | null;
  canCancel: boolean;
  /** The two test-card buttons, on a simulated reader. One card per payment. */
  canPresent: boolean;
}

export function readerPanelSays(state: ReaderPanelState): ReaderPanelSays {
  if (state.busy === "cancelling") {
    return { line: "Cancelling it on the reader...", canCancel: false, canPresent: false };
  }
  if (state.busy === "presenting") {
    return { line: "Presenting the test card...", canCancel: false, canPresent: false };
  }
  if (state.presented) {
    // Still cancellable: the server says so when the card is already being
    // authorized and can't be stopped.
    return {
      line: "Card presented. Waiting for the reader's answer...",
      canCancel: true,
      canPresent: false,
    };
  }
  return { line: null, canCancel: true, canPresent: true };
}
