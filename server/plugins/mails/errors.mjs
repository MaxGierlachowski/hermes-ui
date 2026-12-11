// A failure of the mailbox or of the AI work with a kind the board can tell apart (setup step, offline, error).
export class MailError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}
