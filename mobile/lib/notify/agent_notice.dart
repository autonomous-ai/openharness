/// What an agent's mark says — shared by the two things the dial announces: a turn that finished
/// (`done_notice.dart`) and a question waiting on the person (`question_notice.dart`).
library;

/// What the news is. The NEWEST kind wins on an agent: one that finished and
/// then asked something is waiting on a person, and that is the mark worth
/// showing — the desktop's `AgentUnread` rule.
enum NoticeKind { done, question }
