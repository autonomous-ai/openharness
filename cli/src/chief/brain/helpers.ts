/**
 * Every helper that reads the person's words or their agents', what it is given, and where it runs (part 14, 9): whoever reads them is
 * named. A prompt or a session that is in none of these fails helpers.spec.ts. chief.md says the same, by these names.
 */

/** Where a helper runs. */
export const PLACES = {
  ours: 'Harness\'s own model, on Harness\'s servers',
  talk: 'the talk\'s model: DeepSeek through Harness\'s relay where Harness chose it, else Harness\'s own',
  ideas: 'the ideas\' model: DeepSeek through Harness\'s relay where Harness chose it, else Harness\'s own',
  own: 'the model that learned from the person\'s own calls, on our GPU servers, through the Harness server on the person\'s sign-in',
  hearing: 'Deepgram, through the Harness server on the person\'s sign-in',
  speaking: 'ElevenLabs, through the Harness server, or a tester\'s relay',
} as const

export interface Helper { name: string; given: string; where: keyof typeof PLACES }

export const HELPERS: readonly Helper[] = [
  { name: 'think', given: 'what the person and every agent wrote, masked, to keep the page and open what needs the person', where: 'ours' },
  { name: 'think-look', given: 'an agent\'s newest messages, whether they need the person', where: 'ours' },
  { name: 'think-check', given: 'a decision about to open, and the messages it comes from', where: 'ours' },
  { name: 'think-still', given: 'what was said since a decision opened, whether it still waits', where: 'ours' },
  { name: 'think-say', given: 'a decision, to say it aloud', where: 'ours' },
  { name: 'think-about', given: 'a decision and its messages, what it is about', where: 'ours' },
  { name: 'think-comes', given: 'a decision that cannot be taken back and its agent\'s message, what comes of it', where: 'ours' },
  { name: 'think-unlike', given: 'two decisions, whether they are one', where: 'ours' },
  { name: 'think-passing', given: 'a few messages, whether a question passed by itself', where: 'ours' },
  { name: 'think-borne', given: 'a question and what was just said, whether that bears on it (one word)', where: 'ours' },
  { name: 'think-nears', given: 'a time an agent named, whether it is near', where: 'ours' },
  { name: 'think-ends', given: 'an agent\'s last messages, how its work ended', where: 'ours' },
  { name: 'think-pick', given: 'a decision beside the person\'s past calls, what they would pick', where: 'ours' },
  { name: 'think-why', given: 'a decision and a pick, why', where: 'ours' },
  { name: 'think-proposes', given: 'a decision and its agent\'s message, which option the agent proposes', where: 'ours' },
  { name: 'think-undo', given: 'a question, the ways to answer it and the agent\'s message, whether it is a small thing that can be made the other way tomorrow (one word)', where: 'ours' },
  { name: 'ideas-check', given: 'an idea and the messages it rests on, whether it is so', where: 'ours' },
  { name: 'report', given: 'an order and what its agent did since, one sentence of news', where: 'ours' },
  { name: 'asked-for', given: 'what they asked an agent for and what it wrote since, one sentence of how it stands', where: 'ours' },
  { name: 'past-ask', given: 'the last day of messages, at the first read', where: 'ours' },
  { name: 'past-which', given: 'the last day of messages, which of them need the person', where: 'ours' },
  { name: 'past-who', given: 'one message an agent was given before Chief was there, whether the person wrote it (one word)', where: 'ours' },
  { name: 'past-settles', given: 'an agent\'s message and what the person wrote to it, whether that decides something (one word)', where: 'ours' },
  { name: 'past-own', given: 'the same two where no option was taken, what the person wants in its place and whether what the agent proposed would do', where: 'ours' },
  { name: 'past-so', given: 'the same two and the decision that was read in them, whether it is so (one word)', where: 'ours' },
  { name: 'whom', given: 'what was just said, whether it was to Chief (one word)', where: 'talk' },
  { name: 'lasting', given: 'an answer or an order about to go to an agent, whether it can be taken back (one word)', where: 'talk' },
  { name: 'guard', given: 'the same and the message it answers, masked, whether something that protects is weaker after it, or its agent cannot see what it asks (one word)', where: 'talk' },
  { name: 'draft', given: 'the same, where a word of it names something that cannot be taken back, whether it is only a draft of the agent\'s own (one word)', where: 'talk' },
  { name: 'reads', given: 'what was just heard, how it reads', where: 'talk' },
  { name: 'talk', given: 'what the person says; the page, the decisions, a line for each agent and what it looks up: masked, with no code, a message cut to a few sentences', where: 'talk' },
  { name: 'aloud', given: 'what an agent wrote and how Chief would tell or ask it, masked, whether others may hear that (one word)', where: 'talk' },
  { name: 'done', given: 'what they asked an agent for and what it wrote last, masked, whether that is done (one word)', where: 'talk' },
  { name: 'claims', given: 'what they said, and one sentence that Chief wants to say to it, masked: whether they would think that something went (one word)', where: 'talk' },
  { name: 'fits', given: 'the last eight lines of the talk with what went to whom, what they said, and the message about to go to an agent, masked: whether that is what they want it to get (one word)', where: 'talk' },
  { name: 'which', given: 'the last eight lines of the talk with what went to whom, what they said, the agent that an order is about to go to with what was said last by and to it, and the names of others, masked: whether they left open which one they mean (one word)', where: 'talk' },
  { name: 'needed', given: 'an order about to go to an agent and all that they said in that breath, masked, whether the agent has to know the rest of it (one word)', where: 'talk' },
  { name: 'picks', given: 'an order, which agent Chief asked it was for and what they said to that, masked, whether they pick the one they name (one word)', where: 'talk' },
  { name: 'gone', given: 'a question of Chief\'s with its ways and what they said to it, masked, whether they state that it is done or not needed, or take their answer back (one word)', where: 'talk' },
  { name: 'orders', given: 'the names of the agents and what was just heard, masked, whether an order for an agent is in it (one word)', where: 'talk' },
  { name: 'order-for', given: 'the name of one agent and what was just heard, masked, whether an order for that one is in it, where another got one (one word)', where: 'talk' },
  { name: 'called', given: 'the names of the agents and what was just heard, masked, whether somebody in the room is called by name in it (one word)', where: 'talk' },
  { name: 'through', given: 'what they have said since they began and what Chief said last, masked, whether they are through (one word)', where: 'talk' },
  { name: 'quiet-over', given: 'while Chief is quiet, how they asked for that and what they say now, masked, whether it is over with that (one word)', where: 'talk' },
  { name: 'line-whom', given: 'a note for an agent on LIVE that nobody ended, or a softer word in their pause on the light, what they said before and what was said to them last, masked, whether it was theirs (one word)', where: 'talk' },
  { name: 'line-says', given: 'on LIVE, what the person said last to an agent and what it wrote, masked, to say it aloud as that agent', where: 'talk' },
  { name: 'ideas', given: 'the page, the decisions, each agent\'s last words and what the person wrote in two days: masked, with no code, cut', where: 'ideas' },
  { name: 'own', given: 'a decision and its options, which the person would pick', where: 'own' },
  { name: 'hearing', given: 'their voice while the light listens', where: 'hearing' },
  { name: 'speaking', given: 'what Chief says aloud', where: 'speaking' },
]
