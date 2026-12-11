// The Mails plugin's mail providers: each one is a module of its own that talks to the provider directly
// (today google.mjs: Gmail API, OAuth through the host, ADR 0024). Mail is never read or written through Hermes,
// its MCP servers or a Hermes plugin; Hermes only does the AI work (ai.mjs) on the thread this plugin hands it.
//
// A provider (setting `provider`) is { id, ready, sync, mailbox }:
//   ready(ctx, s)          → null, or the MailError of the setup step that is missing (not connected, …)
//   sync(ctx, s, st)       → { threads, seen, states, cursor, full, checked }
//       threads  summaries of new or changed threads: { id, subject, from, participants, last_date,
//                last_message_id, unread, snippet, message_count, labels, history_id? }
//       seen     ids the provider listed (Set); states { [id]: { known, exists, in_inbox, labels } } of tracked
//                threads that left the inbox or are gone; cursor what the next sync starts from (st.cursor);
//       full     a full list (retention may drop threads it did not return); checked ids whose state was read
//   mailbox(ctx, s, st)    → the operations on one mailbox, each throws a MailError:
//       getThread(t)          { id, subject, participants, messages: [{ id, from, to, cc, date, subject, text }] }
//       listLabels()          [{ id, name, system }]
//       label(t, names, create) → [{ id, name }] set; unlabel(t, names)   (only the user's own labels)
//       archive(t), unarchive(t)                                         (leave / return to the inbox)
//       createDraft(t, draft) → { id } (the card's earlier draft t.draftId is updated); send(t, draft) → { id }
// Every provider can do all of it: the board shows no "cannot" paths. A new provider (Microsoft Graph,
// IMAP/SMTP …) is a module like google.mjs, listed below and as an option of the `provider` setting.
import google from './google.mjs';

export const PROVIDERS = Object.freeze({ google });

/** The provider of the settings; an unknown value (an older or newer version's) is Google, the only one today. */
export const providerOf = (s) => PROVIDERS[s.provider] || PROVIDERS.google;
