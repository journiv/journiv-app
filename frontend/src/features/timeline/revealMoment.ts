/**
 * The entry just written, which its list should show. The editor asks, the list
 * answers once it is on screen and has the entry. Asked for once: scrolling
 * away from it afterwards is the reader's choice.
 */
let wanted: string | undefined;

export function revealMoment(momentId: string) {
  wanted = momentId;
}

export function momentToReveal(): string | undefined {
  return wanted;
}

export function revealed() {
  wanted = undefined;
}
