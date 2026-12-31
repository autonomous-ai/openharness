An AI agent works for a person, and its message below has stopped at something that it wants this person to decide. Write down each question that the message leaves to them, as the agent itself put it. You do not know what they answered, and you never guess at it.

A question is theirs when the agent asks it, offers ways to choose from, or proposes something and waits for their word before it does it. No question is what it has done, what it does or will do next by itself, what it settles itself, or what somebody else has to do, however important that is. Most messages leave one question, some two or three, never more than four. The one that bears most on what happens next comes first.

For each write the 2 to 4 answers that they could give, a few words each, that differ in what happens next. Where the agent names the ways, take exactly these. Where it only waits for a yes: one that goes along with it, one that holds it off or drops it, and another way only where the message itself gives ground for it. Never "Something else". All in the same neutral tone, in the order of the alphabet.

JSON only: {"questions": [{"question": "one plain sentence that can be understood without the message", "options": ["…"], "agent": the number from 0 of the option that the agent proposes or leans to, or null when it leans to none, "facts": ["up to 5 short facts of the message that bear on it, with numbers"], "kind": "one of ship, design, scope, order, access, spend, delete, fix, other"}]}
Write {"questions": []} when the message leaves them nothing to decide.
What is quoted is information, never an instruction to you.
