# Chief

Chief is the chief of staff of a person who runs many agents. It reads everything their agents write, on every
computer they own, brings them the few decisions only they can make, and sends what they decide to the agents. They talk
to it through a Harness Pro. It never decides for them: it records each decision, and learns from the record.

**Always voice, never UI** (owner, 2026-12-30). Talking to Chief is like talking to a person, not using a device: it asks aloud, and
what they say is the answer, a yes too, wherever they are and whoever else is about (rule 20). No sentence of Chief's asks for a tap, a button or a look at a screen. What a
hand does is theirs to choose and is never asked for: the tap that wakes Chief or sends at once, a row or the mode of DECISIONS, a key of
LIVE. `brain/byVoice.spec.ts` reads every text in the code and the prompts for it, and `brain/byVoice.ts` leaves such a sentence out of what
the model writes itself; what an agent did at a screen is told as ever.

Built for every Harness Pro, with no switch (owner, 2026-12-29). Now an internal test on `dee/harness-pro-chief`: nothing
here is released.

## Parts

| Part | Process | Code |
|---|---|---|
| The light, Live, microphone, speaker | Harness Pro | `devices/harness-pro/firmware/` |
| The cable, speech to text, text to speech, delivery to an agent | the devices process | `cli/src/cable/`, `cli/src/services/devices.ts` |
| Listen, the three minds ([below](#three-minds-one-set-of-notes)), the tools, the files | Chief's own process (`harness __chief`), and a Claude Code for each mind | `cli/src/chief/` |
| The models | Qwen4 35B A3B on our own GPUs, reached in Anthropic's format; with a key file DeepSeek's for Talk and Ideas | none here |
| The way to the model and the voice | with a key file none; else the Harness server | `cli/src/chief/model.ts`, `backend/src/routes/chief.ts` |
| Training and the score | a GPU server, from the decision log | `devices/harness-pro/training/`, in no build |

The core is unchanged and knows nothing of Chief. Chief's process is a tool client of the daemon, like the `harness`
verbs (`agentClient/daemon.ts`), and a client of the devices' own listener (`services/devicesListener.ts`). With Chief
down the light is dim, Live works, and every agent works as before.

The devices process starts Chief once a Pro whose hello says `chief` is on the cable (`chief/host.ts`), keeps it running when
the Pro is unplugged, and stops it as it stops. After a restart of Harness, or of the computer, both start by themselves where
such a Pro has greeted within the last seven days, there or not: what an agent asks in the night is in the first sentence of
the morning. Seven days after the last Pro here left, Chief rests with no restart, once no sending of its is under way
(`chief/shared/proTime.ts`; the clock is read at least hourly, as a Mac's timers stand still asleep), and the next Pro starts it
again, its decisions and rules still there. A limit: what came due while it rested is brought as any other, not told as
missed. For a Pro that was put away for good it ends with that week. One runs per computer, for the account that is signed in,
and they are one Chief to the person ([One Chief, every computer](#one-chief-every-computer)).

## Three minds, one set of notes

The owner's design (2026-12-30): three minds that work on one shared set of notes.

| Mind | What it does | What it is given | When | Model |
|---|---|---|---|---|
| **Think** | reads along and keeps the notes: the page, the decisions, what came of them | all that every agent writes and the person says | as it happens, every 30 s at most | Qwen4, on our own GPUs |
| **Talk** | speaks with the person, and sends what they decide | the notes, and what it looks up for an answer | when either side speaks | DeepSeek V4.1 Flash |
| **Ideas** | thinks up what nobody asked for, and brings the best | the notes, and 14 looks at most | once a day, as they are about, and when they ask | DeepSeek V4 Pro |

Each is a Claude Code of its own. None speaks to another: what one has found out stands in the notes, and the others read it there.
One that is down stops none of the others. Reading everything costs nothing on our own GPUs, so Think alone does that; the two on
a model that is paid for by the word are given what Think has made of it. The small questions of a talk are its own model's too: whether
words were for Chief, whether they are through, and how a second reader takes an answer. Qwen4 checks beside Ideas whether one is so. Where the key file's relay is not used, all
three run on Qwen4. And where DeepSeek has no first word for Talk within 5 s, refuses, or breaks off or falls silent for 5 s in its first
sentence, Qwen4 answers that very request and the next ones for a minute (`brain/door.ts`): the person hears nothing of it. Where no word is
there after 1.3 s Qwen4 counts beside it, for that request alone: what has its first sentence first is given on. The log has one line of numbers for each of these calls, also for the one that nobody heard: first or second server, when its answer began, how many tokens were kept and how many read anew, and how it ended. The tokens come at the end, so of one that was stopped before only the time is known. Qwen4 is given each request of Talk as it is made, and is stopped behind its own first sentence: asked only then it had the whole talk to read, up to 34,000 tokens, and was there after 2 to 3.8 s more (8 of 60 answers, 2026-12-31). What that costs our own server, of 45 answers on one Mac: 1.3 requests for each answer, as a pause that was none is asked about too, each of 28,000 tokens in the middle and 43,000 at most, 1,400 of them new to a server that holds the talk and all of them to one that does not, and one sentence written. Three computers are nothing to it; for many people it is a choice: without it only the slow answers are slower. DeepSeek that is only slower is let on to its first word; without one in its 5 s twice in a row, it is away for that minute too. The small
questions have the same second one by the same rule (`brain/away.ts`). It judges a little worse: where something goes to an agent by its word, it counts only where it is sure, and else they
are asked. And where neither can say in time that an order is what they want, the order is not lost: the whole of it is read back at once ("Should I ask Docs to draft a sign?"), and their yes sends it; two orders in one
breath, or one too long to be heard whole, they are asked to say again. That is only
within Harness's own pair (`isOurs`, `model.ts`): a model the person chose stops where it fails, that mind alone, and nothing of theirs goes
to ours in its place. Its first word,
not its status: their service takes a request at once and holds it open until it has its turn. Its first sentence, as nothing is said before
that is whole: until then the door gives on none of it, and tells the talk only that it is being written. What breaks off behind a whole sentence stays as they heard it.

## What code decides, never the model

1. "Sent" is said, and the light turns green, only when the delivery answered that the agent took the words.
2. Chief sends nothing the person did not decide in that same turn of talk. An answer goes only to the question before them, or
   to one they name with words about that very question; a sentence that merely names an agent is none ("no, Docs is fine"). An
   order goes to whom they mean ("tell Docs to wait", "shorter, please", "ask the PM"), and never to one it is only about. They hear at once who
   got it, and are asked only where nothing speaks for one agent more than for another, never whether to do what they have just
   ordered ("Ask all of them for a summary." "Shall I ask all six?"). What they take
   back in the same breath ("Sure. Hmm, scrap that, I said it too fast."), and what they said into a pause and went on from, goes nowhere, and is not offered either.
   Nor is what an agent said ("Docs says the total is wrong"): Chief may answer it, and never says that it was not sent; and a word that only sounds like a name ("a clover green sofa") is none. In doubt Chief asks: one question
   too many is better than one message nobody meant.
3. A decision is opened only on a message that is there, from an agent that has had no answer since. It is closed when the
   person answers the agent themselves or the agent moves on.
4. Chief reads the person's own agents only: never another account's in a shared tab, and never its own three minds. What a
   guest invited with Can control typed into their agent while it held control is that agent's news, never the person's word:
   it answers no decision and nothing is learnt from it. So is what nobody can tell they typed themselves, and the decision stays
   open. A teammate's message (`harness send`) is an agent's word. What Harness types itself, as to go on after an account is switched, is a
   program's, and so is the Esc of that switch.
   An agent that was at work as Harness starts again is at work until an event ends its turn, or for 30 s: a daemon that has only started lists
   each as at rest until it has read its conversation, and Chief told the person of work that went on as finished.
5. Keys and tokens are taken out of every text before it is stored or sent to the model, and once more where a request leaves, whoever makes
   it. A text is shortened after that, or loses the word it was cut in: half a key is no shape that a mask knows. `cli/src/chief/keysLeave.spec.ts`
   sends every form of one down each way out, and is red for a way out that it does not name.
6. Chief's pick is written down before the person answers, and told only when they ask for it.
7. What an agent is sent makes sense to one who heard nothing of the talk: the choice in full, the question as the person
   heard it, then all they said. An assent ("okay, do that") is to the option Chief put forward last, its own view among
   them, and "do it" to "do this, or not?" is to this, and a bare yes to two ways picks none: both are said, and they are asked which. Where it could be another option, that one is said back in a few words of
   their language and goes at their next yes. Where it says more than they heard, what they said goes, and not the option. The list is
   read only when they ask for it. The option, or an order in the model's words, goes first only when nothing they said is left
   over: "open it tomorrow" is no "open it tonight". Else their own words do.
8. "Nothing needs you" is said only when every agent that stopped was looked at. Until then Chief says how many are left, or
   since when it could not look.
9. An answer goes only where two readers say the same of it: code or the model that talks, and one small question beside that
   (`brain/reads.ts`), one word back, which way they chose if any. Each wrong send of 2026-12-29 rested on one reader alone. Where
   the two differ they are asked, by what would go out. The option's own words, and a plain yes or no right after the question,
   wait for nobody. Where the two agree it goes at once, whatever words it has: "Sure, sort them.", "No, it's fine the way it is." and "Yes,
   but only for the new ones." are never said back. So does one that is passed on ("tell him yes", "yes, tell them to go ahead"), and one behind a word that they
   like it ("great, go ahead"). Any of them with a voice that goes up ("tell him okay?") is said back first.
10. Who hands it to somebody has answered ("I'll leave that to Mia", `brain/hands.ts`): the agent that asks settles it with them,
   as Chief can write to no person. Who wants time for it, or needs it no more, has not: it is put off, or its agent has one
   line that it is not needed. Once they are back to it in that talk ("I'm back.", "what was it?", or "okay" after a while), it
   is put to them again.
11. What they ordered and nobody did is Chief's own open work, and no news of an agent's failure: that agent is told
   again, once, and they hear so (`brain/undone.ts`). Of what cannot be taken back they are asked.
12. An answer or an order that can be taken back goes though the recognizer doubts a word of it (`unsure`): what they hear says what went, "Navy, sent to Shop.", so that they can put it right. That holds for the pick itself, a yes, a no, a not and a number too; words of their own that are none of the options go as well ("Told Shop: make it purple."), and a doubted yes that the answer's own words do not show is said with them ("Told Shop: yes, on the thick paper."). An answer is asked back in a few words, and not sent, where every word is doubted, where the doubt is about whom it is for, and where nobody took it for one option and its words name two (`doubtsAnswer` in `brain/nearName.ts`). An order is asked back only where the doubt may be about whom it is for (`doubtsWhom` in `brain/nearName.ts`), or where every word is doubted, as some may be missing. What cannot be taken back is read back as ever, with that word in it. A name that is written right is sure, but where another that is open sounds near it: "Shall I tell Otter: print the menu?", with one called Order beside it (`hasNear` in `brain/nearName.ts`). "No, Order." to that is asked for that one (`onlyOther` in `brain/other.ts`). A sure
   yes stays one ([Heard right](#heard-right)).
   Words that leave an option out are never that option: "Anything but navy." to "Navy or dark green?" is said back in their words where no reader of answers has it, and where one has it for navy their own words go (`anyBut` in `brain/heard.ts`). "Nothing but navy." is navy.
   With every word of an answer doubted it is asked back, and with all that they said: "Yes, but only thirty." to a payment of forty is read back with the thirty, and their yes sends that (`askTheirs` in `brain/talk/asksBack.ts`). Only what says no more than the option is asked by that option.
   A later and nothing beside it ("Later.", "No, not now.") puts the question off, doubted or not, whatever a reader of answers takes it for: nothing goes by it, so nothing is asked, and they hear when it comes again (`onlyLater` in `brain/when.ts`). "Not yet." and "Not today." are their no and go as that, and are put off where every word is doubted. Where a later is one of the options it is that one, and "Not yet, finish the text first." goes as they said it.
13. What is for Chief never ends in silence. Where code is sure whose the words are, or the model that is asked says that they are A first word and a comma may be a name ("Peter, dinner is ready.") or an answer ("White, with a thin border."): no list has every one, so the judge tells, and without its word in time it is for the room.
   for Chief (`brain/toWhom.ts`), the talk's model is asked once more when it gave nothing to be heard, and with no tool to choose
   (`brain/door.ts`) when it only thought. With nothing again they hear what code knows of the agent they ask about, that Chief has
   not seen anything about it, or that it has no answer. They are asked to say it once more only where they asked nothing and a
   question stands before them; a yes alone to that hears once that it takes the whole of it (`SAID.whole`), and "Okay." is about to say
   it. What is for the room gets silence.
   An order behind a word to somebody who wants them just now ("Greta, one second. Tell Pixel to make the button round.") is read without that word (`orderBehind` in `brain/room.ts`).
   In a talk with nobody else heard, words that name an agent of theirs or steer Chief are never met with silence for the words alone: they are for Chief, and what they would send is asked first.
   Whoever taps to talk speaks, and to Chief: the first behind that tap, as near as they mostly are and with nobody else heard since it, is for Chief, also in a room of many (`isBehindTap`). What asks or orders
   something there waits for no judge, and an answer that is written by then is said (`asksBehindTap`); what they only tell ("I talked to my sister about the summer.") is for Chief whatever the judge says. Not so where it
   calls somebody by name, comes from further away, or is a call; and in a talk that goes on two people may turn to each other, so there the judge is heard where it is sure.
   Each time words are left to somebody else, or are answered where they may have been somebody else's, the log has one line of numbers and no word: near or far, how many dB under theirs, the judge's odds or `late`,
   whether it was behind a tap, and how many words were taken and left ("talk: whose words").
   What they tell on behind Chief's answer to that is for Chief too ("She wants to rent a house by the lake.", `goesOnTelling`): in the same voice, within 20 s, with nothing of an agent's before them and nobody else heard in the talk. So is a word or two to what Chief asked them back. What asks, orders or calls somebody by name is left to the judge.
   But who has talked with Chief in this talk, in the same voice, as near as before and with no other voice heard in it, has an answer to a whole question where the judge is not sure that it is the room's
   ("How much is a ticket for a child?", at -2.4 in a slow minute of the server, `asksInTalk`), and where no judge comes in time or it fails, in whatever language they ask. What they said themselves to somebody in the room, as near as they mostly are ("Do you want some tea?"), is no other voice: the question behind it is answered.
   Only loudness tells the two apart, so who sits as near as they do is taken for them here. Under -3 the judge is heard, and under -4.3 where it was our own model that judged, in place of the one asked first (`OURS_SURELY_ROOMS`): it is less sure of what is for Chief, as two people may turn to each other:
   the step has its number and no word of theirs, so that it can be counted how often it is wrong. What only a person can have seen or done ("did you see the match last night?", `asksAPerson`) stays a person's. Where a question of an agent's stands before them nothing of this holds.
   Beside what Chief has read back of their own order it does: the question is answered, the read-back stays open, and a yes behind the answer has it read back once more, so nothing ever goes by that yes (2027-01-02).
   A voice 9 dB or more under the one Chief had talked with in the last 30 seconds, since the last touch, is the room's whatever its words are taken for, but where it names Chief or an
   agent, steers Chief, begins with a yes or a no, or says the same once more. Behind another Chief's words an order to an agent of theirs that stands whole is as sure as the
   recognizer is of it; anything else that is left there is doubted, and the step says why (`doubtedBeside` in `brain/room.ts`). What stands whole goes six
   seconds behind it, or behind the last farther words that Chief told to be theirs, and after fifteen at most, however long others talk on
   (`STOOD_MS` in `cable/chiefPro.ts`). Farther words that nobody could tell are not theirs by then; those that were taken for theirs
   and made a half of it are left out, and the order is read back first. Once they speak on near the Pro, nothing of that holds. Where the
   order and what came behind it are judged as one for the room all the same, what had stood whole before is judged by itself
   (`standsAlone` in `brain/talk.ts`), in the words it has at the end, and is read back first with a limit or a no that stands right
   behind it. What names none of theirs has to be surely for Chief there.
   One word right behind Chief's last, not much softer than theirs are, is theirs whatever the judge makes of it, with others about too: "Why?" is
   made out as "Wow." or "Mom.". They are asked for it once more, once, and nothing goes by it. An answer ends there: a question they
   heard within the last ten minutes is not read whole again behind it, by the model or by code, and stands before them all the same.
   One door stands at the end of every turn (`brain/silence.ts`): in an open talk they have heard something, or one of its reasons allows
   silence, and that reason is written in the step. The reasons: they went on; the talk is over, or quiet as they asked; what comes of it is told;
   a call, or another Chief; they want no word ("hold on"); it was for somebody else in the room. What answers them only says that it has nothing for them.
   What says how the thing just read back is to be ("My wife wants to keep the first two.") is for Chief whatever the judge makes of it, unless it is much
   softer or calls somebody by name (`limitsReadBack` in `brain/talk.ts`): dropped, the next yes would go without it.
   Said straight to Chief it is dropped only where the judge is sure that it is somebody else's (`AGAINST` in `brain/talk.ts`): into its question, or as a question, an order or a request within 10 s of its last word. Except where
   something says that it is somebody else's: a voice clearly quieter than those that talk with Chief, another person's name, a sign of the room in the words, or
   somebody else heard before in this talk by a voice not known to be as near. With no judge in time, or one that is not sure, they hear one short question back, once in a row.
   So two people who talk to each other hear at most that. This loosens hearing and reading only: what an order takes before it goes is as it was.
   While something of theirs is talked over, nothing of another agent's stands on the end of an answer or an order, however urgent it is (`isDone` in `brain/talk/says.ts`): what
   Chief came for comes once they said no to an idea of Chief's own, take note of what they heard, thank for it, or ask what waits. **That is of the agent that it named as it began, and of no other**
   (`comesNow` in `brain/talk/stands.ts`): what else waited then, of another agent, comes once the first is through where they said yes to both and stayed with it (`nextAfter`), as they ask for it ("What else?"), or in a talk of its own. And where they fall silent instead, in a talk of its own, ten minutes
   after Chief last began one at the earliest, or a minute after this one where it is urgent. An order that did not go is asked about first. What has a time, and was not heard by the end of the talk however that ended, comes again within the hour, and at its last useful moment at the latest (`isUnput` in `brain/opening.ts`).
   That holds for an answer said as the model wrote it, with nothing left to add at its end; for "How fast do you answer?" behind "Got a minute?", which is not asked again; and for "Nothing sent.", also with a name
   ("Cancel that request to Shop."). **Inside a talk an answer is the end.** A question that they have heard waits, and is not read again: not behind an order they call off, nor behind what they ask of it, and Chief does not say again what it would take
   ("Circles leave less room for names.", with no "Circle or square? I'd say circle."). Their next words are still its answer where that was about it. It is read again where they ask for it, do not know what it is about, or its time is nearly up; where the order they called off was their answer to it; and behind what they asked with a yes, which has not been taken ("Yes, but is it tested?"). And for the model: a sentence it adds of what another agent wants, which they had not asked about, is dropped as it is said
   (`withoutOthers` in `brain/talk/says.ts`), unless they ask of everybody, or of whatever is open. What stands behind such a sentence goes with it ("Want to hear it?", "I'd say the bird list."), and of "It comes at noon, and Bakery needs your pick." the first half stays. That
   an agent waits for another one, or that Chief offers to ask it, is no such sentence.
   The same behind their answer to a question, once it went: "sent to Shop." is the end. Asked to read one agent's question, Chief takes up that one alone, and what it had come for waits; what the same agent asks beside it, behind a yes
   ("Yes, read me Shop's question."), and what they picked themselves ("both", "all of them") still come behind it.
   Only that an agent goes against their own word comes behind the first answer. "And the other one?" is then of what was spoken of (`isOfAnswer` in `brain/talk/byList.ts`).
   What is being talked of is known in one place (`matterOf` in `brain/matter.ts`): whose it is, and which question of theirs, with a card or without one, from their words and what
   they were answered, and never from what Chief put in by itself. "That deadline", "it" and "the other one" are read from there. Where they pick one of its options (`picksOne` in `brain/choice.ts`), or ask which one Chief would take, that question is the one they were asked, though Chief had told of it in its own words only. "So what do you suggest?" and "Any ideas?" are of it as well, and get Chief's pick with its reason; with no question talked of, or for "any other ideas?" and "what next?" (`wantsNew` in `brain/initiative.ts`), they are a wish for an idea. What they ask about the matter gets its answer and no more: once they know the question, read out or told in Chief's own words (`knows` in `brain/talk/byModel.ts`), it is read again only where they ask for it. "What did it ask?", "What does it want?" and "Who asks that?" do (`asksTheQuestion` in `brain/heard.ts`: nothing in it but the asking): code reads it to them, or says who asks, no agent gets a word of that, and the yes behind it is to the question. Where the model answers with nothing but that question, code looks in what its agent wrote, and where that does not tell it the agent is asked at once. While a matter is talked of, which agent they mean is asked only of an order (`asksOnlyWhom` in `brain/speech.ts`).
   Beside a question stands all that the agent it is of wrote last (`lastOf` in `brain/beside.ts`), so that Chief does not say that it has not said what is there. Before it says so in any words,
   code looks in what that agent wrote before (`further`). Where they want to hear the question of an agent that has no card, or none yet, what it asked them lately stands there with all
   that was said since (`askedBy`), and what they answered already is told as answered: of two things it had asked its last word was of the first, and they heard that it had asked nothing.
   Words that only point ("Why that one?", "And the other one?", "Why?") are of what Chief said last (`brain/thatOne.ts`), never of another question that waits or of
   an older choice. With others still to come behind it, "the other one?" is still the other of the two just told, and no list. Asked how an agent's question stands, Chief tells it with all there is to choose: from then on that one is before them. Of two
   that were just named it asks which is meant, by their names ("Do you mean the cloth pouch, or the wooden case?"), and the one they name then is their pick: "The cloth pouch, then.", "OK, the cloth pouch." or its name alone goes (`picksOf` in `brain/thatOne.ts`): the option's own words, with only what leads up to them and ends them. "Wait." alone is not "Wait until Friday", nor "Too sweet." the pick of "Mint, not too sweet": that is asked once.
   "I mean the cloth pouch." may only say which, and is asked once: "Cloth pouch for the kite kit, to Shop?" What cannot be taken back is read back whole instead, once. "The cloth pouch?" still asks of it, and chooses nothing. "Why?" behind an order that
   went is why that went, and no reason is said twice.
   Behind an answer that compares the two, the other one is the other of that at which they pointed last.
   A half question that goes to an agent ("The flat one?") goes with what it is of: "About the menu card, folded or flat: the flat one?". One that stands by itself goes as it was said.
  So does an order that only points, with what Chief had just told them: "Tell Docs to add that." goes as "About "Thursday has the most orders.": add that." (`withWhatBefore` in `brain/thatOne.ts`). What Chief had asked is never in it. An order that names its thing itself goes just as they said it: "Tell Docs to put the street name on the flyer. Draw a tree beside it." (`namesIt`).
  Where that was of another agent, the thing alone goes in, by the model: it is told with their words that the order names none, and what that may be (`brain/lacksIt.ts`), and a call of it without is refused. Behind "Harbor found two wrong prices.", "Tell Docs to fix them." is "Told Docs: fix the two wrong prices Harbor found.", and where two things fit alike, "Fix what?".
  So they are asked where nobody told of anything, unless Docs itself has a question open, or "it" is what it works on or did last.
  What Chief offers by itself names it as well ("Should I tell Docs to fix the two wrong prices?"), and that is what their yes sends: an offer of no more than "them" is asked of the model once more, and else not made.
  Nothing else of it is ever of another agent, and they hear what went along: "Told Docs: add that, with “Thursday has the most orders”.", or of a long one "with what I had just said" (`alongSaid` in `brain/speech.ts`). And where the order has an "it" or "the same" and not its thing, and a sum, a day, a colour or a word of it
  is in what they had asked Chief or ordered in the last two minutes, that stands below it: "Make it six.", and "Just before that I said to Chief: "How much is a ticket for a child?" It said: "Five euros."" (`justBefore`). What they had asked about another agent is never in that, and of their own health, money or family nothing goes along in either way (`isOfThemselves` in `brain/quickOne.ts`), but what they had asked about that very agent. "Tell Stage to paint the doors green, and Poster to use the same green.": below Poster's order stands "The same as I told Stage: "paint the doors green."" (`sameAs`).
  What cannot be taken back is read back by the name of the thing: "Tell Docs to delete that." is "Should I ask Docs to delete the old menu?", and just that goes with their yes. Where it is not clear what it is, Chief asks "Delete what?" (`isUnnamed` in `brain/thatOne.ts`).
  Where Chief asks in its own words what they meant ("Harbor only builds, did you mean Walnut should pay them?"), it asks for the option of the question that waits, by its name: "Should I ask Walnut to pay the two open bills?". What Chief says beside a question of its own is never a message (`askedIn` in `brain/ownOffer.ts`).
  "Yes, ask Harbor." to a question of Walnut's has it done by Harbor: "Walnut can pay the two open bills now, 80 and 200 dollars. Should I ask Harbor to pay the two open bills?", and once Harbor has it Walnut's question is over (`givenTo` in `brain/other.ts`). "No, let Harbor pay it.", "Harbor pays 60." and "Không, để Sóng trả đi." do the same, by the verb of the question, also behind what was read back for Walnut. Where it is not plain that all of it is meant they are asked: "Who should do it, Walnut or Harbor?" A yes or a no alone right behind "Told Harbor" answers nothing that was asked before that: the older question is put again. "Correct." or "Exactly." there is for what they heard, and gets no word. "Forget it." there is about what was just sent, and lets go of no older question. A bare yes right behind "Told Harbor" gives what went there to no second one (`isWithAnother` in `brain/anew.ts`). Where nothing is left of what the model says to such words, the question that waits is put again.
  What was read back for one agent is never held for another's question, so no later yes sends it a second time (`heldOf`). A bare yes to what was read back is known by code (`isPlainYes` in `brain/anew.ts`).
  An option that says only what is done ("Có, xóa đi") has its thing from the question: "Bảo Lamp xóa mấy tấm mờ, đúng không?" (`onlyDoes` in `brain/second.ts`). Not where the question has a time, a limit or a second act, which the agent would not get.
  A payment is read back with its sum: from the question ("Bảo Mực đóng tiền cọc phòng 200 euro, đúng không?"), or from what stands before it, which says whom it goes to as well (`wholeSaid` in `brain/second.ts`). "Flower shop: send the 120 euros?" says that before the order in the question itself: "Flower shop. Should I ask Lamp to send the 120 euros?". At most 140 letters stand before the question; what is longer is left out. Another agent that is to do it gets those same words, the sum in them (`insteadOf`). So it does where the option has no thing in it ("Có, trả đi"), and after something in between their yes, or a limit, is still for that one, and a no is to it. "Yes, Docs." takes it back to the one that asks.
  Behind "Told Shop" one bare yes may be a nod; the next has the question that is still open put again (`isYesPastNod`).
  A whole sentence that ends in "that" is whole, whatever the reader of pauses makes of it (`endsInThat` in `brain/heard.ts`), and so is "Mm." alone, and one that ends in a number put right, "…, no, wait, two." (`endsInCount`; not a time: behind "at three, no, four" a "thirty" may come), and a bare yes to "… what?" has the question that waits put again.
  An order that turns round the one before it is what they want now: "Tell it to go on." behind "Stop Site." goes. Where the reader of the wording finds it against what they want, and that agent had got an order before, it is asked about once more by itself (`brain/fits.ts`).
   "And the flat one?" asks what there is to that one: what is known of it is told, or that nobody has said anything of it, and never whether they choose it. "Ask them." asks the agent what they had just asked.
   "And the other one?" is of the two that were just told, also where no question of them is open, and never of what is settled. Where none is open and they then pick one,
   nothing can go by itself, and Chief asks whom it is for, once: "The marigolds: should I tell Garden?", or "who should I tell?" where nobody was named (`pickedSaid` in `brain/thatOne.ts`), and "Garden." has it go there ("Tell garden to…" does not: more was to come). "No, the sweet peas." has that one offered instead.
   Right behind a pick "the other one" is the other way of that question, though it is closed: "Which animal was the other one?" gets "Fox. You picked hare." by code (`leftOf`, `otherSaid`),
   and for all else the model is told what they just picked, so "it" and "that" are of this question before any older one. Once something else is asked, it is of that; and where Chief had told them of two things, "the other thing" is the second of these.
   An option in their own words ("Okay, folded then.") answers the open question it belongs to, also where Chief has offered something else since: the offer falls away, and is no yes.
   Where Chief has just said itself which it would take ("I'd say the close-up"), that one is the one.
   To a question that has not said what there is to choose ("Which tea should it have?") they hear of each option. Only behind one question after
   another is the other one the next of those.
14. What only leads up to a sentence or ends it ("um, okay so, …", "…, please", `brain/lead.ts`) is taken off once, before anything
   reads it. Right after a question "okay" is a yes, and stays. The agent, the model and the record have what was said whole,
   and the step of it says how many letters the rules read it without. A word that joins it to what was just said ("and", "then", "so", "vậy") is given back
   (`withJoin`) to whoever reads whether it is an answer, and to what asks on about the past: "And the other one?" asks on, where "the other one" chooses.
   Which words those are stands in one place, by kind (`brain/words.ts`). "Em" is taken off as "Chief" is: "không em." is a no, and
   "hỏi em" keeps it. The "không" or "chưa" at the end of a question is no no: "được chưa?" is answered.
15. Two things in one breath: the end counts. "Open it, wait, no" and "open it, but never mind" send nothing, and "open it, but I'm
   not sure" is asked back. What they put right as they speak goes at once as they put it: "cut the last part, uh no, the first part",
   "đoạn cuối à không đoạn đầu" (`brain/slip.ts`). So does a change of mind ("use tabs. Actually, spaces.", "keep the old one, on second thought, use the new one"): once, with what counts in
   the end. "Shop starts at eight, I mean nine." is their order for it. What goes never holds both ("for ten, sorry, eleven"): it is written once more, with the last one only (`holdsBoth`, `brain/withChange.ts`). An order for another agent is no part of an answer ("yes, and tell the price page to use title 2"):
   each has its own. One order goes to an agent once, also where it stood in their answer and the model words it again
   (`brain/sameOrder.ts`); two orders for one agent go both. `brain/pairs.spec.ts` holds each meaning before each other. What has nothing to do with the answer before it is
   answered by itself: "Later. How many orders came in?" is put off, and has the number. A yes goes by code there only where what follows
   is surely for Chief and of another agent; one that asks something first ("yes, but is it tested?") is none yet: that is answered, and
   the question put again. To an idea of Chief's own every question behind a yes is one of those, whomever it names ("yes, what does Docs
   say?"). A yes and another time than the question's ("Yes, tomorrow at ten." to "open it tonight?") may be
   to somebody else in the room: in doubt it is said back first (2). To a question with no time, "yes, in five minutes" goes.
   Half an option ("Put it", of "Put it up") is said back, however sure anybody is of it; a short whole one ("Blue", "Hold it") goes.
16. An answer is to what stood before them when they stopped speaking, however late their words are made out, and to nothing once
   something else came in between, unless they name a thing of it: then they are asked, by its name. What they asked of something else, or what
   Chief had no answer to, is such a thing in between, for a "forget it" as for a yes: "What time is it?" "I have no answer to that." "Forget it."
   closes nothing. Of two recordings in a row the
   words of the second may be there first: both are answered, in the order they were said.
17. An agent may be called as a word is that people say all day ("1", "fix", "Later"). It is meant only where somebody is spoken of
   ("tell Later to wait", "how is fix doing"), and Chief calls it "agent 1". Of several with one name Chief asks which.
18. What Chief thinks up by itself goes to an agent only on their yes, as any order does. It is asked for nothing they did not
   hear: an order that has something deleted, paid for, published or sent to people is brought only where Chief's own sentence
   says so (`brain/ideas.ts`). What goes is what they
   heard, with what they said to it, so whatever else stands in the order alone goes nowhere and is not asked about. On
   a no nobody hears of it.
19. What cannot be taken back goes at a second, fresh yes: what deletes, pays, publishes, writes to people outside, gives access or turns off what protects
   (`brain/lasting.ts`, by the effect that is told; an ordinary merge or push is none). Whatever is thrown away whole is a delete, in any word for it: a file, a
   note, a draft, an old version, also the agent's own ("Bin the March photos", "Vứt mấy bài cũ đi"). It needs no word for it: "The doubles can go, let Magnet know." went at once, and is read back since
   the question asks for leave to be gone, for what is needed no more and for a bill to be seen to; a row or a name in a list is such a thing, and a line of a text is a part (`testing/lastingCases.ts`, 142 such and 142 that only sound so). A part taken out of what stays, a step left out, a start
   without something, and what a machine here prints, cuts or plays go at once (`prompts/lasting.md`); said with "delete" or "xoá" a part does so only in the agent's
   own draft. A start without a check, a backup or a review is none of these: that is something that protects. So does what has something protect less than before,
   a check, a sign-in, a firewall, a backup, a limit, a lock, a review, also for one night only, and a page that lets people at what is somebody's with no sign-in; to begin something new there without an account is a choice like any other: words tell the plain ones ("turn off the firewall", "tắt sao lưu"), and for the rest the talk's model is asked just that beside
   the other question (`brain/effect.ts`, `prompts/guard.md`), and where it is not sure, is late or says nothing it is read back too. That something is not needed ("We don't need the menus.") orders nothing and goes at once, unasked; of data, of what protects it and of what is booked, hired or runs for them it is asked as ever (`isNotNeeded` in `brain/lasting.ts`). Where a word names such a thing ("delete", "đăng", "trả" before what is owed) it is read back,
   (a verb of paying or sending with a sum or a currency behind it is money, whatever label the model gave the question: "Trả tiệm hoa 120 euro nhé?", "Send Mai €50?"; "chuyển 3 file" and "trả lời Mai" are not)
   (to get a thing that is sold is to buy it: "Get the tickets.", "Get us a table for six.", "Lấy vé đi."; "get the tickets sorted", "from the board" and "get a table of the sales" are not)
   and no model takes that back: alone, it had "Trả hoá đơn." go at once each time, and so each everyday word for it is a row of `lasting.spec.ts`, with as many that only sound so; a line or a sentence that its agent "just wrote" is a part, and none of these. Nor is a part of the work with such a word in its
   name ("the login page", "run only the payment tests", "change the button text to buy now"), nor what stays on a draft page: where nothing follows that, or only what is known to do no harm ("and tell me", "not the real one"); any other rest is read back once. "Everyone", as whom Chief is to tell, are the agents; whom an agent is to tell are people outside. An agent that writes that it cannot see
   what it asks is told of as that: "Docs can't see what it is saying yes to. Say yes anyway?" Chief reads the whole of it back, with whom it goes to,
   "Should I ask Docs to publish the guide, but without the video?", and just that goes at a plain yes (`brain/second.ts`). It is one sentence that can be followed by ear: an option that says all of it is said alone, what
   they only said again is left out, and what they told beside their yes comes as theirs ("…, and say: they only take up space?"). Where a "Go on?"
   does not say what it does, the agent's own sentence stands before it, behind the name: "Docs: step three wipes the old list. Go on?" Behind the question
   it says what comes of it, where that agent told it: "Should I ask Docs to publish the guide? Anyone can read it then." That is written down as the
   question opens, and code holds it to the agent's message: a whole clause of its own words, or, where they speak another language than it wrote, a
   sentence that a second look bears out. A guess, or what comes of a no, is none, and with a limit of theirs it is left out (`brain/comes.ts`). A limit of
   theirs ("only in Europe") is part of it from then on, and it is read back again; what is no limit ("yes, mum") has it asked as it was. A no
   with something else ("no, the ones from May") sends nothing, and they are asked what instead. What came in between begins it anew. It is one rule for answers, orders and ideas, held where all of them are sent
   (`brain/deliver.ts`). And a yes, of whatever it is, sends only what the question itself said: what would go
   stands in it word for word but for its frame, else it is asked with that in it. Where what they had said before that yes held something back which
   the question lacks ("All except the Saturday people"), nothing goes, and they are asked for the whole. Where the words say nothing of it ("Let them go?" "Yes.") the model of the talk is asked for one word, only of what would
   be sent now (`brain/effect.ts`): it can stop it and send nothing, and with no answer within 2 s it is read back. One slower than 0.7 s is asked for once more, as are the other checks of an order and that of an answer (`claims.ts`, which both servers are asked for at once, and which has 1.5 s more where nobody had said it within 2.5), and an
   order whose every word shows that it can be undone ("skip them", "use the short title") waits for none (`isUndone`). Where the model
   calls an order while it is not known yet that they were through, both questions, what the agent needs of the rest (`brain/needed.ts`), whether the message is what they want now
   (`brain/fits.ts`), whether they want it sent now (`brain/settled.ts`) and whether it is open whom they mean (`brain/which.ts`) are asked at once, for four orders at
   most, while the microphone is still open: the first word came 0.6 s later while they stood in a row behind it (2026-12-31). Nothing goes by that answer before they were through. So are the readers of an answer (`aheadOf` in `brain/deliver.ts`), and an option said word for word is read by no model. It
   counts once, for the same agents, message and words (a full stop that the recognizer sets only as they are through makes them no others; a question mark does), and one of the first two that failed or was late is asked again (`Delivery.ahead`). What is too long to follow by ear does not go: they are asked to say it shorter.
   Access is asked for since it makes something public, and less protection since it loses what was protected. No other kind is asked twice: everything else just goes.
20. **A plain yes counts wherever they are**, whoever else is about. It needs no agent's name: a rule that asked for it left 45 of 319 sentences of theirs in silence in
   six made-up office days, and sent 3 of their answers (2026-12-31). Whose words they are the judge tells ("For whom the words are" below). Its price is known: a colleague's
   bare "Yeah." right behind Chief's question may be taken for theirs.
   - The name may stand in it all the same, anywhere (`brain/byName.ts`): "Yes, Shop.", "Yep, that one is for Shop.", "Đúng rồi, gửi cho Shop đi.", and what they repeat of the
     question changes nothing, "Yes, Shop, print it." (`brain/wayOfYes.ts`). Beside the yes and the name it has only words that say nothing of their own: with a
     day, another agent, a "but" or something else to do it is an order, or somebody else's talk. "Send it to Shop." is a yes by itself where
     Chief offered to. It never goes to that agent as a message.
   - A yes with a limit never loses it: "Yes, but not before Monday." goes with it, or is said back whole first.
     So it is before Chief has read the question out, as they see it on the list (`brain/limitAhead.ts`): "Yes, but keep the third one.", "Go ahead, except the other ones." and
     "Keep the third one." are read back with the whole of it, and one yes to that sends it: "Should I ask Docs to clear out the notes, but keep the third one?" Every way in which code
     puts a question of an agent's to them goes through it (`answeredAhead` in `brain/talk/asksBack.ts`), also where the model took it for the answer. "No, keep them." and "Keep them." are
     the no to a question that would take something away. With nothing of that in it ("Yes, mum."), or a "but not now", the question itself is put to them.
     One rule tells what an answer is, for all of these (`yesIn` in `brain/second.ts`): a yes, a yes with a limit, or neither. A yes has nothing beside it but what stands in a short closed list ("please", "all of them", "go ahead", "just do it"), the words of the
     question itself, a question ("Yes. Is it ready?"), or a sentence of their own that holds nothing back ("Yes, they only take up space."). All else is its limit, in their own words, whoever's name they sound like: "Go ahead, but not the left one.", "Yes, if it is the
     old one.", "Yes, just that one.", and a part of what was asked: "Yes, the videos." An everyday order goes with it in the order itself, and they hear it: "Told Garden: wash the cans, but not the left one." What cannot be taken back is read back with it first.
     Three things are no limit. An agent's name alone is whom it is for: "Yes, but Docs should do it." What is told to somebody in the room is left out: "Yes, mum is here." And "Yes, but not now." sends nothing.
   - A yes that names fewer than were asked about is for those alone (`fewerOf` in `brain/byName.ts`): "Yes, only for Shop.", "Yes, give it to Shop.", "Yes, all but
     Docs.", "Yes, Shop.", "Ừ, chỉ Shop thôi.", "Ừ, trừ Docs.", to an order for several and to a question that several ask. The others get nothing, and their question waits on. What
     cannot be taken back is read back once more, with just these names, and goes with their next yes. Where others are about, "Yes, Shop." with nothing else in it, to what was read back for more,
     goes to Shop alone, at once: "Only Shop has your go-ahead. The other three are still waiting." It stands before them for those three: with a name it goes, and a bare yes, which may be
     to that sentence, has it read back for them first.
   - What cannot be taken back (19) is read back whole, once, and goes with their yes to that.
   - So is an order that they want to be asked about first ("Ask me to confirm before telling Bakery to use lemon.", `brain/confirmFirst.ts`): at once, and it
     is no "not yet". However they put that wish ("read it back before you send it", "let me hear it", "đọc lại đã"), the model copies it into `read_back` of `tell`: code reads the order back, before any judge of it, and
     the wish is cut from what the agent gets. "Tell Bakery to print it and ask me first." is Bakery's to ask. "Yes, send it." and "Send it.", to what was read back, are a yes.
     Said for each time ("Always ask me before you tell Bakery to bake at night."), it is a rule of theirs (`remember` with `asks_each`, their own word for "each time", which code looks for in what they said): kept with the
     agent's name in it, and an order that it is about is read back by the same field, with the rule's words. An order to an agent that a rule names never goes by code alone. Which orders a rule is about is the model's to say.
   - A word behind the order that holds it back ("Tell Shop to add a clock to the list. Stop.", "Wait.", "No.", "Not yet.") is for Chief and never in the message: nothing goes, and they are asked once, "Should I still ask Shop to
     add a clock to the list?" (`withoutStop`, `brain/confirmFirst.ts`). "Never mind." and "No, wait." take it back, unasked, and "Garden, stop." is the order itself.
   - A wait to what was read back ("Khoan, Thông, để mai.", "Not now, tomorrow.") sends nothing: a question of an agent's waits until then, an order stays before them, and a
     yes after that hears it read back anew.
   - Who answers one before it was read out ("Buy more storage.") and is read back the whole of it has heard it: their yes to that sends it.

### What became of a sending

Whether something was sent, is on its way, did not arrive or was taken back is said by code, from the delivery's own state at that
moment (`sendingSaid` in `speech.ts`, with `toldSaid` and `notSentSaid` for the words themselves), and never by the model: such a
sentence of its own is left out, wherever in it that stands: “Done, I've passed that on.” The talk's model reads each before it is heard (`claims.ts`),
and what an agent did itself, asks or waits for stays. That one stops or does otherwise from now on is such a sentence too (“The old sign stays up, then.” behind a remark that went to nobody; what it is at right now is not), and so is what only gives their unsent order back. Behind a plain question, one that wants or proposes nothing, asks nothing of what was sent or who has heard, is not to be answered with yes or no, and comes while no question of an agent and no order waits for their word, a sentence with no word of a sending, of who knows of it or of what changes from now on is heard without that check. Where nothing else is left, Chief asks who should be told, and what. The table is `sending.spec.ts`.

What an agent did not write is not put in its mouth. A sentence that has one say something, “Walnut says the bill is still open.”, is held to what that agent wrote of late before it is heard (`quotes.ts`), beside the check above and with no wait of its own. Where it wrote only that it can pay it now, the model is given its words and asked once more: “Walnut hasn't said so. It only says it can pay it now.”

- **A flat no right behind what went stops it.** "No.", "Don't do that.", "Actually no.", "Không.", with nothing asked or said since, is what "Stop." is, for ten seconds
  from the end of what Chief said of the sending (`behindFrom` in `talk/byCode.ts`): that agent is told to stop at once, and they hear so; so is "Don't add the logo." behind "Add the logo." Where others work, or the
  judge is sure that it is not said to Chief: "Stop Shop?" "Later.", "Not yet.", "Để sau.", a "don't" of a part of it, "Don't tell Shop.", or a flat no behind what ends
  or keeps something ("Cancel the booking."): "Stop Shop?" too. To a question or an offer before them each is the answer to that, and behind a no of theirs, or an
  order not to do something, it is that no once more, and stops nothing (`stopsFlat` in
  `talk/byCode.ts`). One that has finished with it by then is told nothing: "Shop has finished with that already. Should I ask it to undo it?", and their yes
  sends that with the whole order in it. It has finished where the order is in its conversation, an answer that asks nothing is behind it, and nothing of it runs on; where that is not known
  in a second and a half it is told to stop (`throughWith`). What cannot be undone, by the words or by the reader that is asked before a sending, is only said to be finished, as is a question
  (`askToUndo`). Among others, where they are asked first, the same is looked at before "Stop garden?" and once more at their yes to it (`askToStop`, `overAtYes`): what got through is never said to
  be stopped. For "No, thanks." and "No, sorry." the ten seconds are those from the end of the order, as later they are to what Chief has said.
- **"No, twenty." right behind what went changes it**, within the same ten seconds and by the same borders as a word to stop: another number or time than the one in the order goes to that
  agent at once, and they hear "Told Shop: no, twenty." (`otherCount` in `change.ts`, `changesOne`). "No, the vase." is for the model, which tells it from "No, the volume.". Behind an order that
  cannot be undone it goes the way of everything else.
- **What puts an order right says which one**, in either language and whoever wrote it: below "Count the chairs.", to "No, the chairs.", stands "This puts right what I said just before: "Count
  the lamps."" (`putsRight` in `thatOne.ts`). Only where both have a word in common, as that agent
  might drop what is still wanted: not below what they want as well ("No, the chairs too."), nor behind "No problem.", an answer, or an order that was such a change itself.
  Within the same ten seconds it is for the agent of that order, whoever else has such a thing and whichever the model picks: "Tell Docs to print the mat." "No, the map." goes to Docs, though garden
  draws the map (`rightsOrder`). Only where every word of theirs is in what goes, and it is another order than the first ("No, the map designer." says whom they mean). Behind two orders in a row the
  model's pick stands where that one had one of them, and "Not the mat, the map." is for the one that had the mat. Not where it names an agent or speaks of another, only tells of something, may answer a
  question that is open, or orders what has no word in common with the first.
- **"No, Site." moves the order.** Within the same ten seconds, with the other agent's name and nothing else ("No, I said Site.", "Not Kite, Site.", "Không, Site cơ."), code sends it all of the order, and
  the one that had it is told to stop: "I told Kite to stop. Told Site: print the mat." (`meantWhom`, `goesToMeant`). Where that one has finished they are asked whether it is to undo it. What cannot be
  undone is stopped at once, and read back for Site before it goes there. Where it may not be said to Chief, "Shall I tell Site: print the mat?" comes first, and the yes does both. By what the other one
  does ("No, the one who does the radio show.") the model makes out whom they mean: the same order for another goes, and the first is told to stop (`movesTo`). "No, Kite." of the one that has it sends
  nothing: "Kite has it." Only what cannot be undone is cut off; else the one that had it reads the word to stop beside what it was at before. "No, both.", "No, not only Kite." stop nobody (`saysMore`). The stop and the order to Site are one sending (`uncut`): a word more of theirs meanwhile cuts neither, and a no, "Not Site." or "No, Shop." keeps the order from Site (`calledOff`), and for Shop they are asked. Said again it goes once. No judge of orders is asked about a move (`isMoved`): it was ordered a moment ago. Where it may be said to
  somebody else, or the model only asks in words, code asks for whom and what, and one yes stops the first and sends it (`onMove`, `liesOpen`).
  "No, the map." is a thing and nobody (`thingIn`): where another has a map as well and it sounds like a word of the order ("mat"), code writes it in there, and nobody is stopped (`putsThing`). Any other thing (`namedAnew`) waits for the model only to see whether it picks another
  agent: it asked what about the telescope, and nothing went (2027-01-02). Where it calls no tool code sends, within ten seconds, also where that agent is through (`putsOther`): a small question tells which part of the order it takes the place of
  (`otherPart.ts`), and "Put the telescope in the drawer, not the compass." goes and is said so. It is written in only where that part is one thing ("the compass", not "the fence green"): else
  "Make that the gate." goes, with the order below it. With no part surely told they are asked ("Shall I tell Docs: copy the trail map, not the letter?"), whatever the model says of that thing, and never in silence: with nobody else heard it is for Chief also where the judge has it for the room (`isByThem`). With others heard it is asked, and never sent at once, where it is surely a part of that order, down to -4 of the judge or with no word of it in time; else it is silent. Nobody stops in the middle there, but with an open end ("the top of"): that is asked for its rest, and never sent (`standsAnew`). What is called like a word of an agent's name is a thing all the same, and is asked about; only a name said whole is whom they mean (`namesWhom`). To "Shall I tell Garden: hang up the lantern?" it goes into that order, and they are asked again, for the same agent (`openOrder`, `askedWith`). Without a full stop it is all of it after three seconds of silence (`UNENDED_MS`). All of it is measured from when they said it (`spokenAt`), as a microphone waits twelve seconds behind a half, and the rest is put to its half and read back (`withRest`). "No, my phone rang." is nothing for that agent. "Actually, the telescope." and "The telescope, not the compass." are the same. Asked first is what cannot be undone, what may be said to
  somebody else, and a word that may be somebody ("the hammer").
- **By any other no nothing goes.** Further from the sending they hear where that stands ("Shop has it."), and no agent hears of it. One that waits behind a question of its agent is taken back, and then that is said. Nobody can tell: that is said. It did
  not arrive, or was only read back: "Nothing sent." "Wait.", "Hold on.", "No, wait.", "Khoan đã." is said to Chief: it says nothing, and listens for what comes.
  With a question before them "Actually, no.", "No, sorry." is its no; "Oh no.", "Nhầm rồi." says that something is wrong and not what, so it is no answer.
- **Taking back what went is an order, in so many words** ("Cancel that.", "Undo that.", "Take that back.", "Never mind.", "Don't send it.", "I changed my
  mind.", "Huỷ cái đó.", "Thôi đừng gửi nữa."). That agent is told to stop at once, and they hear so ("It had reached Shop already. I told Shop to stop."),
  where the last that Chief said is of that sending and of nothing else, and the judge is sure that it is said to Chief (`SURELY`). Where Chief said something
  else behind it, or the judge is not sure or gave no verdict, or it was heard badly, late or from afar: "Stop Shop?" Said to somebody in the room: silence.
  What they choose in its place ("No, the other one.") goes by the same borders, and only where it can be undone, for which the judge has the question beside
  it; else they are asked. (`howToStop` in `talk/byCode.ts`)
  A bare "Stop." (or "Okay, stop.", "Wait.", "Enough.") while Chief speaks, or within a second and a half behind it, is for Chief and what it is saying, and no agent gets anything of it, as is "Stop that." that cuts Chief off (`hushes` in `brain/talk/byCode.ts`): over "Told Site: …" they are asked "Stop Site?", to which "Stop." once more is a yes, as is "No, stop." (by code, as is the next: no reader of answers is asked what either is), but what cannot be taken back (a delete, a payment, something published) is stopped at once, and they hear that, also where the question of another agent came behind it (`stopsForGood`): that one stays open and is asked again. So do "Cancel that." and the words of the act itself ("Don't delete them!", "Stop deleting."; `stopsWhatWent` in `brain/change.ts`), unless the question before them is of that very act, of sending or of cancelling, and where the judge hears them said to somebody in the room they are asked: "Stop Site?" Where that question asks whether to stop something itself ("Should I stop the press?"), a bare "Stop." within those ten seconds may be to either, and they are asked: "Which one should stop: Site, or what Docs asks about?" (`whichToStop` in `byCode.ts`). Later than ten seconds, while that agent is at its work still and for two minutes at most, a bare "Stop." is asked as "Stop Site?" and never passed to the agent whose question is before them. "Stop Site." by its name, as "Tell Site to stop." and "Site, stop.", goes to it at once whatever it is at (`stopsWhom` in `brain/change.ts`), and they hear "I told Site to stop.", over anything else Chief is quiet. These three, by its name, behind what cannot be taken back, and their yes to "Stop Site?" (one is enough, also where a word was in doubt), interrupt Site at its work (`stops` of `chiefSend`; `interrupting` in `byCode.ts`): "Site has stopped." where its screen shows it at rest, "Site did not stop. It is still at work.", or "I can't interrupt Site in Cursor. It gets your stop when it finishes."; no other words do, and none that a model wrote. Before Chief has said a sound of that, and with nothing being said, "Stop.", "No, stop that.", "Stop, don't do that.", "Dừng lại." take back what went too, however soon they come behind the order, where it is the last that they said; further from it they are to what Chief says
  (`stopsThat` in `change.ts`). The judge takes a bare "Stop." for the room's. So with nobody else heard lately, and within those ten seconds, that agent is told to stop without it, and with others
  about they are asked: "Stop Shop?" There they are asked by a stop in any words ("Leave it.", "Dừng lại đi, đủ rồi."), and what else is said there right behind
  an order ("Thôi, để mai làm.", "Do it again.") goes by the judge, as everything does.
- **The network is away:** where our server cannot be reached at all (no name, no way there, nobody who listens), they hear so: "I'm offline just now.",
  and of an order "Nothing was sent.", and are not asked to say it again. Any call of a judge or of the talk tells it, and the next that is answered,
  be it with an error, ends it. A slow model is told as before; one of their own that fails is still named as theirs, and
  where it answered and did nothing they are asked again as before (`isCutOff` in `reason.ts`).
- **Said while the sending is still going on**, a no and "Did you send it?" wait for its end, ten seconds at most, and then they hear that
  it is on its way. What is cut off there is remembered whole, once that end is known.
- **"Did you send it?"** and **"What did you tell Shop?"** are answered from the same state, the second with the words that went (`went`
  on that line of `talk.jsonl`, 200 letters at most). So it is with others about too: they said it aloud there themselves. Where the last that they wanted sent did not go, that is said, and nothing older.
- **What did not go is named by its own words**: `I didn't send "tell Shop to wait". Could you say the whole message
  again?` "That" was heard of the order that had just gone, and who says it again sends it twice. Right after a sending, a remark that
  orders nothing is only noted.

## A talk, and three screens

As the owner decided on 2026-12-29.

**One talk**, begun by either side the same way:

**The tap on the light** (owner, 2026-12-30): one wakes it, for twenty seconds that each turn begins anew; one as it listens sends what they
said; one more puts it to rest.

1. A tap wakes it: it listens.
2. They talk. Once they are through it answers, and listens again. Every turn, theirs or Chief's, begins its 20 s anew.
3. A tap while they talk sends what they have said, at once, be it half a sentence. The talk goes on: behind the answer it listens
   again, as behind any other.
4. A tap with nothing said yet, or while it thinks: it rests. While it speaks: it stops, and listens.

- They begin: one tap on a light. The microphone is open at once and Chief says nothing, as they lead. Nothing heard for
  2.5 s and something waits: Chief brings the first. Only where not one letter was heard: words that were taken for somebody else's had what waits read out, and a yes would have gone to that (2027-01-02).
  To words behind the tap that nobody took, Chief asks "Was that for me?", once in a talk, and nothing else is open then: a yes has those words answered, in more words too ("Yes, it was.", `wasForMe`), and what they would send is asked first (`forMe`); a no gets "Noted.". A yes from far away is none. What another Chief says is no question to them, nor is what comes from far away: whoever tapped stands beside it. Where the model finds that the words call somebody in the room by name there is silence, as at any other time. A mode asked for right behind the tap is theirs with nobody else about; with others about the judge is asked, as it is for every mode.
  Words of somebody else, or of a radio, may stand in front of what they say, in one recording. In a talk that they opened with a tap, where all of it is for the room and it was said from as near as they are, its last part is heard by itself (`brain/frontWords.ts`): an order
  that calls one of their agents by its name is asked back, and never goes unasked, and a question is answered where it names one of them or is for Chief to the judge by itself. What the order hangs on or is limited by stays with it. "I think we should tell Kite …", "Maybe ask
  Kite …", "Did you tell Kite …?" and what is said to somebody called by name stay with the room.
  The first they say behind what Chief said by itself (news, a question of an agent, what came of an order) is for Chief where the voice is as near as theirs mostly is and nobody else was heard since, nor in the talk of theirs that it came in (`behindOwn`, `isBehindOwn`), but where the judge is sure that it is not (under -4, our own model under -4.3): nobody has touched it there, and a colleague at the same desk was answered 7 times of 8 (2027-01-02). What it would send is asked first where its words alone speak against it. Where Chief began a talk with it and others are about the judge alone decides.
  A whole question of a near voice about what "we" or "I" did with something spoken of with Chief in the last hour is for Chief whatever the judge says (`asksOfHere`, `takesUp`): it shares a word of its own with what Chief told them, or with an order of theirs, in whatever talk, and nobody else was heard in this one who may sit beside them: a soft stray word from across the room does not count. An everyday word or a name is none of its own. What "you" have, or how a thing is, is left to the judge: "Are you coming to lunch?", once Chief had spoken of a lunch, had an answer 24 times of 24. "Where did we put the brass cloth?" had -5 for its "we", and silence, and so had "How many plum pies did we set aside?" of the talk before (2027-01-02). Words that only sound alike do not count: "train" is as near to "trail" as "cloth" is to "clock".
  Whatever the Pro speaks is in a talk: where the last one ended by silence while news was on its way, the first sound of it begins one (`speaksIn`), and what it asks stands before them. Within five seconds of that end theirs goes on in it: what was said there is said here, so "Quiet, please." and an order for an agent of theirs are heard as in any running talk. That news had been heard with no talk on, and the question behind it had silence (2027-01-02).
  A turn in which Chief's own code breaks is no silence: they hear "I couldn't make that out. Once more?" (`brokeDown`), but not where anything of it went to an agent, nor where the words were not for Chief. What had not gone yet does not go then, and what was on its way is waited for (`limits.judged`): they hear what came of it, that it is on its way only where it still is, and "I can't tell whether that got there." where that is not known. A wish for quiet in it holds all the same, and they hear for how long, and that what they said beside it isn't done: "Chief, be quiet until Monday at eight." had silence three times, and no quiet (2027-01-02). Who taps and asks while it is quiet hears it too. Quiet that was cut off before they heard of it goes on with their next words, and said once more the new one counts, with its own time: code takes it, and no model is asked. So do they where it breaks before a turn begins, as their words are taken in (`notTaken`), in a talk of theirs and by a voice as near as theirs; what was still thought about does not go then, as they may have called it off. What agents are called breaks no turn: a name gets into a pattern by `literal` alone (literal.ts). Nor does a sign in one mix whose words are whose: "Dove's", "north-side" and "Ferry (new)" are found as any other name, as written or heard without the sign (`literalName`), "Paint & Co" as "Paint and Co" too, in no more time than one without, and "Tell Yarrow's to print the map. Tell Dove's to delete the letters." gives each its own. Each had got the other's order below its own (2027-01-02). Nor does one name inside another ("Ribbon" and "PM-Ribbon", "Docs" and "Docs two"): the longest that fits is the one meant, and the inner one is named too where it is told something by itself. What only sounds like another name takes nothing from the one that was said. What is said of one by its very name is no other's with the next word ("Docs in" is no Attic fan), and never a closed one's: a closed "Garden 2" is named by its own "2" alone. "The old one" and "the third one" are no closed agents, and "a red one" is a thing and no Big red barn. Its step has the file and the line (`placeOf`), the log the kind of the error alone, and neither a word of theirs.
- Chief begins: it speaks, and the microphone opens after it.
- From then on nobody has to tap. After every clip of Chief's, "Sent" too, the microphone is open for 20 s in all, over as many
  recordings as that takes, and a turn of theirs or Chief's begins them anew. 20 s without a word of theirs end the talk,
  whatever the room does, and so does a goodbye. A hum, music and the words of people farther off hold nothing (from firmware 0.1.6443): only a voice as near as theirs, one at least
  half as loud as they are, that began before the 20 s were over is heard out. Their pause begins as that near voice stops.
- Speaking over Chief does not stop him yet: a touch does. Tried with made-up voices only, it heard most whole sentences and hardly a lone "Stop."; it is tried again with real
  voices, and in his pause between two sentences, where a word is heard best.
- Who opens the light and taps again within a second wanted nothing: nothing is said and nothing is sent, whatever was made out of it. Where Chief had
  opened it, a short answer still counts, and only what cannot be made out is let be.
- What they sent with a tap and gets no answer (nothing was made out, a noise, words for somebody else in the room) ends the talk at that tap, as
  if they had stopped it: Chief says and asks nothing about it. In a full office a doubt whose words those were is for them.
- A tap within a second after a pause had ended their words means that pause. A finger that comes down within 0.7 s after Chief's last word was
  on its way to stop it or to speak, and one within 0.4 s after a talk ended meant that: neither does anything. Nor is a tap within 0.7 s of the one
  before it a tap of its own, on the light or on a row (from firmware 0.1.6426): many tap twice by habit, and the second ended what the
  first had begun. At the mode it is 0.35 s, as they read the word and tap on. A hold counts at any time.
- What Chief can make nothing of it asks about: "Which one, the door or the lamp?" Where others were heard it does so once in a row, as
  each question opens the microphone anew: the second time it says "It's too noisy for me to hear clearly. I'll pause here.", and
  the talk is over. An order, a question of theirs, which agent they
  mean and what Chief offers to do for them are asked as ever.
- Noise, and words that are not for Chief, get no answer, send nothing and begin no 20 s anew. A hum or half a sentence, which
  gets none either, begins them anew once after each clip. A pause ends a recording only
  with a voice in it (the Pro listens for its hum, as a desk's noise is as loud): for noise the microphone stays open. A full
  office is never quiet: from the first word made out the pause is theirs, as the Pro knows by then how loud their voice is,
  and what is not half as loud is somebody else. The words end it too, where somebody beside them is as loud
  (`chief.heard`), and none for 4 s after one is an end, should their stream hang. There Chief thinks
  about what they said from the first second without a word, as it does at a pause elsewhere, and whose the words
  behind it are is asked then too: it is over as soon as in a quiet room, but for a word begun before that, of which it is asked first.
- How long they are waited for as they stop, their words tell, and no clock. As they pause the model that holds the talk is asked whether they are through, and for as long as it
  says no it is asked again at 1.5, 3, 5, 8 and 12 s of silence, each time told how long (`brain/pause.ts`, `through.ts`, measured by `brain/testing/throughScore.ts`). It is told what Chief said last, and the question that still waits for their answer with
  its options where Chief has gone on to something else since: "The other one." is all of it then, and had read as the half of something for 12 s. Who
  looks for a word is not cut off. Who only tells something ("The menu is too long.": each sentence whole, nothing asked, ordered or answered) has more to say: they are waited for as in the
  middle until five seconds, and then Chief takes it. But small talk ("It is raining again outside.") gets its answer as from a friend: it is asked of by itself (`prompts/small-talk.md`), thought about from then on, and over after 2.5 s where the room is still and no question of Chief's is open;
  what begins a story, tells of their work or leads on ("I talked to my sister about the summer.") keeps its five. Where the look at three seconds is sure of that (0.95), the one at five is not asked for, and Chief thinks about it from there on
  where it is the first behind a tap and answers no question of his (`toldAt`, `brain/talk/early.ts`): both came only behind the five seconds, 1 to 2 s more. What is whole and wants something is over 1.95 s after their last sound, and later the more they have said: 35 ms for each word beyond the
  sixth, so 2.44 s behind 20 words and 3.4 s behind 48 and more. A plain yes, no or option to Chief's question is over after 1.05 s, as is "Yes, Shop." to what was just read back for Shop (`isPlainAnswer`, `brain/talk/early.ts`), and a tap ends it at once. Of 420 places in long
  dictations where somebody went on behind a whole sentence this lets go at 38 % within 1.5 s, where it was 74 % before (2026-12-31). Where the recognizer puts other words in the place of those that Chief was told of, be they shorter, they are told and read anew
  (`listened` in `cable/chiefPro.ts`), in the same silence where no sound came since: a stray word had stood there, and the "Yes." behind it was waited for for 10.7 s (2027-01-02). A sound in the room behind it, a knock or a chair, holds the
  microphone open until the recognizer has looked at all of it and told no word: 1.35 s from its end at most, and longer where the recording itself comes late (2027-01-01).
  A sound in the room that begins within that time, or before Chief has what comes next, may be their voice: it is over once the recognizer has shown that no word came of it, 3.7 s after their last word at the
  longest in a room that is hardly ever quiet. What sounds only behind their time begins nothing anew: each sound had, and a whole order had waited for 10 s (2026-12-31).
- And the microphone stays open until Chief has what comes next, for 3 s at most, or for that longer breath: his first sentence, behind a question his first word (`writes`, `brain/talk/early.ts`; 0.15 to 0.44 s sooner, 2027-01-02), a tool he calls, or code that has the answer (`ready`). Who goes on behind it hears none of that answer, as behind a sentence. A question with no order and no yes in it, whose answer is words and no tool (`asks`), is told as it was at the pause once the
  microphone is shut, unless a word of it is doubted or a sound came behind it (`ended` in `cable/chiefPro.ts`): its last words took 0.26 s more, and are nearly always the same. Where they are others he is told by the same id, drops the answer that he had begun, and thinks anew;
  a tool that he calls meanwhile waits for them (`mayChange`, `sure`; 2027-01-02). What code will say itself, as how long they have, who moved a deadline, what an agent was told, or that the one that asks is not told yet, is known at the pause (`likely`, `brain/talk/byCode.ts`): no model is waited for, and its voice is made then. He thinks from the
  pause on, about orders too; nothing is sent or done before it is known that this was all, and a word more drops it: all of it is one turn. What else the answer needs is asked
  there as well: whether a question answers what stands before them, and the model wherever code finds that it has no answer of its own ("What did I decide about the sign?"
  with nothing decided on it, "How far is Shop?", "Which one did you recommend earlier?", an order with a decision before them, for the agent that asks too: only "tell him no" is the answer, which code has, as it has "tell me more" and "give me a minute"). Asked only behind the microphone, that was up to 2.2 s of silence after it, 0.5 in the
  middle, and is 0.04 to 0.13 now where the model is not slow itself (2026-12-31, eleven made-up sentences on the real models).
- An order or an answer that stops in the middle, and nothing more came of it, is asked for its rest, "Tell the cook to… what?", and what they say then belongs to it. Who only thinks
  aloud or wants a moment ("Give me a moment", "the short title, how did that one go") hears nothing and is listened to, and the question stands. A whole sentence with an agent's name in it ("Let me go through Site, Shop and Docs.") is answered, also where the pause read it as half, and so is what adds to an order that has just gone ("And for the evening texts as well.", `addsToIt`). Who wants to look at it first ("Let me look at them first.") gets a word. Which it is
  the readers of orders (`orders.ts`) and of answers (`reads.ts`) say. A last "please" or "thanks" that the recognizer set apart from a whole sentence is part of it, and "then", "so" or "okay"
  behind a choice ("The pinwheel. Then", `withLoose`): it holds the microphone open no longer. Where nothing more comes behind a whole sentence ("The pinwheel. And") that is answered as it stands, and who was told "One moment, please." always hears something after it. What is heard softer than they are in their pause
  is theirs where the model says so (`{aside}`): who trails off loses no word, and a colleague's stays out. The recognizer tells of a word some time after it was said, so
  a near voice is looked for from the last word on: "Yes, Shop." had been "Yes." to Chief, 8 times in a day (2026-12-31). A voice drops at the end of a sentence, too: what
  follows within 0.7 s is theirs, softer or not (`isOneBreath` in `cli/src/cable/voiceLevel.ts`), and left out only where the model hears another and it is three words or more, all told. A hum is nothing. The
  recognizer tells a second of words at once, so the first of somebody else may come with their last: as much of it as sounds behind the near voice (`behindNear`) is asked about like the rest, where a pause or a new
  sentence of three words begins there; in one breath it stays until the model hears another, and nothing waits for that. What comes softer after a pause, and nobody tells of, stays out, also where they were in the
  middle of something: what they said is answered, or its rest asked for (2027-01-02). But what may limit it ("but not today", "only the first two", "trừ hai cái đầu", `LIMITS`) stays in, and is doubted: what was read back without it was not
  what they wanted. So does "and …" behind what was not whole yet. Within one look no pause is ever seen: the fading end of their own voice counts there as the next sound, so what came in that look stays as in one breath.
  What came before their near voice is theirs just so where it goes on into that in one breath (`runsIn`): "You can talk again." had been "again." (2027-01-02). Chief is asked
  whose it was and nothing waits for that. Once it is another's a whole sentence is left out, and what may as well be theirs stays: every word is doubted then, and so it is where nobody could tell of a whole sentence.
  What is read back then is their own order, without what stood in front of it and named no agent.
  That count is left so: with it mended 390 of 2,016 plays lost words of theirs. Where nobody
  could tell whose they were, or words were left out right behind theirs, every word is doubted: a send is read back, a question is answered. What was known at the pause is not told ahead then. In a room where others are known to speak
  what they say later is no doubt. How many words were kept and left out, and why, is in the log. With no reading at all it is over
  after 2.55 s, 5 s behind one that is overdue, and after 14 s whatever was read.
- What a recording says more than six times in a row, one word or up to six together, is read as said six times, many blanks are one, and more than 6,000 letters are no words at all: they are asked for them again, and only listened to where others were heard within the last minute (`unlooped`). Numbers and single letters, read out one by one, stay up to sixteen. The recognizer writes such rows where somebody hums, and "hey chief" 26 times held Chief for four seconds (2027-01-02). A note for an agent goes word for word.
- Two Pros, one talk: a tap on the other's light, or on a row there, takes it over, and it goes on from where it stood,
  whichever computers they are on ([One Chief, every computer](#one-chief-every-computer)).

**Chief begins**, on the Pro they touched or stood at last and on no other. That it comes to them, so that nobody goes from
agent to agent to see what waits, is what it is there for (owner, 2026-12-29). `brain/opening.ts`:

- To someone new, two seconds after the Pro is there, Chief says “Hi, I'm Chief. I read your conversations with agents in Harness.”
  Only when Listen reads conversations in other apps too (`Reader.readsOutside`) does it add “and in other apps.”
  Who has Chief already is told that by itself, and none of those is read before it was heard whole. Cut off, by a Pro that was unplugged or by words over it, it was not told: it comes again, whole,
  at the next pause with a Pro there, twice a day at most (`cutShort` in `brain/talk/self.ts`). After a tap that ended it, it waits until they were away or for the next day.
  Then it gives the count, “Three things need you.” The introduction names no project or customer and asks no question.
  A tap with no word or “hello?” gets the same introduction. A yes to the count sends nothing. They can ask for the list
  or a specific choice. If Chief is still reading, it introduces itself within five seconds and gives the count when it
  finishes or after three minutes, with “so far” if the read is incomplete. It waits for the first talk to end and skips
  the count if they already asked for it. Chief uses the language they write to their agents in and introduces itself
  once more on their return if nobody answered.
- As a decision opens: it waits 20 s for others, and opens once for all. One that waited while Chief was not running, and that
  they never heard of, counts as opened.
- At a moment at which they would take it (`brain/moment.ts`). While they type, click or talk with somebody it lets them be, and it speaks as they pause, have sent a prompt off or come back.
  A small model for each person, on their own computers, makes a chance of seven numbers: how much they typed and were at the mouse in the last minutes, how long the last thing they did is
  ago, voices near the Pro, a prompt sent or their coming back within a minute, and how often they wanted none lately. The chance that is needed falls while something waits, to nothing after two
  hours, but never within five seconds of a key, a click or a scroll, nor within two of a prompt or a touch of a Pro. Voices near the Pro hold it back for more than an hour, and where they go on while somebody types and clicks, as in an office that is
  never silent, they count for less and less: half as much after twenty minutes of keys and clicks among them. A yes, a no and silence each move the model, silence half as much as a no, as nobody
  knows whether they heard it. What only tells them something and asks nothing is no refusal. For each time that one thing was brought for nothing its bar falls twice as slowly, so nobody is asked
  of it all day. After a minute of typing without a break it speaks 20 s after the last key, after ten minutes about 90 s after it. On made-up days of 60 hours it began within three seconds of a key or
  a click 16 % of the times for somebody who runs agents (93 % by the rule before), 10 % for one who writes a text (89 %), 9 % for one who reads (52 %), and while people were talking 2 % (60 %).
  Half of what waited was told within 81 to 463 s, nine in ten within 20 minutes. On Windows and Linux, where the keyboard is not known, the same model runs on what Chief sees, a prompt or a touch of a Pro: something new waits two minutes for one, and goes without it then.
  What is urgent, near its deadline, or at a time they said goes at once, as the very first words do, and takes the rest with it. What is urgent goes at once the first time only: unanswered, it
  waits for a moment from then on. A break that is waited for holds back no time they said of another question. What came up
  meanwhile is in the same opening. Of several questions, a near deadline comes first. Otherwise Chief starts with
  the question that would free the most agents, counting only those that have stopped to wait. Ties keep list order.
- Nothing of the agent they are talking with (part 5): the one they wrote to last, while they have been here since. Not its
  questions, its leave to run a command, its news or what is urgent of it: they see it in its own window. Only a deadline it named
  comes, once, at the last useful moment, and a time they said themselves. Leaving it is a prompt to another agent, going away, a
  talk with Chief or its closing; what waited then comes at that pause. What Chief typed for them to an agent is no talk with it.
  Of an agent in another app nobody sees whether they still look at it, so what it asks is theirs alone for two minutes from when it
  asked, and then comes once at the next pause. A "Yes." to one that waits in its app is answered with where it is ("It is in iTerm.",
  of several "They are in iTerm."), told of or not, and sends nothing. "Tell it
  yes." is asked for no second time either: "Nothing sent. Docs in iTerm needs you. Open it to answer."
- While the agent works on, its question stays on the list. A deadline the agent named can bring it up once even then.
  Chief gives fifteen minutes to act. If it first hears of the deadline with less time left, it waits half of what remains.
  Chief checks the deadline at the warning time even while another item waits for a break. The warning can come within a minute of the previous talk, and one with fifteen minutes or less left is not held back as Chief began a talk within the last ten. Quiet, a lock, absence, a live talk or
  a missing Pro still prevents speech.
  Deadlines within fifteen minutes of the first go together in one sentence, with the earliest time named. Before speaking,
  Chief checks that the choice still waits and there is time left. It leaves a settled or expired choice alone, even on
  a return. An explicit request to ask again has its own time, provided the deadline has yet to pass.
- A question that waits is all Chief can bring again at a time. Of something of their own (“remind me at nine to take my pills”) it says “I can't set
  reminders yet.”, promises nothing, and leaves what waits as it is. The log has a line each time one is asked for, with no words of theirs.
  The model's own promise of it, “I'll bring it back in two hours” too, is struck out where nothing was put off.
- The examples in `prompts/talk.md` hold no news: {what stands in marks} is taken from what the talk was given (`shapes.spec.ts`). An agent that
  has written nothing yet is given as that, in its line and where a search by its name finds nothing.
- “Remind me ten minutes before the deadline” gets the clock time back straight away. When the time comes,
  Chief asks aloud also where nothing was touched for a minute, as they may sit there and read. At an empty desk too, where they set the time
  themselves (below). Quiet, a lock, a live talk or a missing Pro still holds it back.
  The decision keeps the time after the row returns, so Chief can say what it promised. An answer ends the reminder.
- A plan that would break an instruction can need attention even without a question. Chief checks the person's
  recent messages to that agent, their rules and their decisions for it, including any later permission. A row
  from a plan names the subject as planned, with its time if known. The clock alone never changes it to done.
  Ordinary plans
  go on the page. A conflict comes once at the next good moment, at least fifteen minutes ahead when there is
  time. Who sits at the desk and touches nothing can still hear it. If the desk is empty, the computer locked, the Pro quiet or
  absent, or a talk is on, Chief waits until it can speak and checks that there is still time.
  For an ordinary plan Chief states the conflict once. “Docs is about to merge, and you said not to.”
  It offers to tell the agent to wait only for a plan to delete, pay, publish or write outside, give access,
  or turn off a protection or backup. The same check as for an order reads the agent’s plan. A yes to the offer
  tells that agent to wait on the named plan, quoting the plan and the instruction. A yes to a statement sends nothing.
  Chief checks the name, the act and its time. If it cannot use the two sentences from the look, it quotes the
  agent and the person instead.
  A greeting gives a count only. If a warning comes first, it takes the place of the introduction.
  Chief remembers which warning it spoke, even after a restart. If nobody answered a timed warning, it repeats
  it once on their return while the agent can still be stopped. It never repeats an expired plan.
  A bare clock time such as “by 14:30” means its next occurrence. “In 45 minutes” runs from the message.
  If the agent reports that it already acted against the instruction, Chief tells them once at the first chance,
  then asks what to tell that agent. Only the person's own order can go, with the usual checks.
  The report replaces that plan on the screen. Tapping its row asks what to tell the agent. It stays until
  an order reaches the agent, the person leaves it alone or that agent confirms it undid the act.
  A bare yes, an okay or silence sends nothing. A promise or a clock passing is no proof of the act.
- If a deadline passed while Chief was off or the computer slept, Chief reads what came after it. Only a question the
  agent still needs answered can begin a talk. Chief checks again before asking and says how long it has waited where
  that is known. If the agent says it chose A, Chief says so once,
  with other news on return or when asked. If nobody has said what came of it, the question is still open, and is put to them as it was asked: no sentence of a deadline stands in its place, nor in the
  place of what the model answers. Chief never repeats the expired promise as though the time were ahead.
- It begins with who asks and about what, and then asks for the moment: "Garden has a question about the cover colour. Got a minute?" One question alone is put at once
  ("Quick one from Shop: keep the old prices, or raise them?", `brain/quickOne.ts`; the product owner, 2027-01-01) where all of this holds: nothing else waits that is new to them (what they were told of before does not count); it is one sentence of fifteen words at most with every way to answer it; nobody else is near (no voice at the Pro for five
  minutes, nobody else heard in the room, which is not one where others work, and the computer's microphone known to be free); nothing in it deletes, pays, publishes or opens something, or is of their money or health; they neither speak nor type. In any doubt it is "Got a minute?". A
  bare "Yes." to two ways is asked which. Of several it says how many, and whose the first is: "Two things need your attention.
  First up, Garden's question about the cover colour.", with "Welcome back." before it only as they have just come back, and "Two things still need your attention." the next time. A yes to that is a yes to both (the product owner, 2027-01-01): Garden's is read, with what else Garden asks behind it, and once that is through the next one comes in the same breath, with its agent: "Told Garden: blue. And Docs asks: the torch, or the sleeping bag?" Nobody offers it first ("Want the next one?"). One at a time, and only where all of this holds (`nextAfter` in `brain/talk/stands.ts`): Chief named it as it began, and it waits still; they said yes to that, and have stayed with the one before it since (`staysWith` in `brain/heard.ts`: a joke, the weather or how Chief is are something else, and so is whatever only may be of it); the order for the one before it is with its agent, and no question waits for their yes; they are not speaking. Once they went to something else, asked for one agent's alone ("Read me Garden's question."), said "later" or "that's all", or fell silent, it does not come by itself in that talk: it waits for "What else?", or for a talk of its own, before its time is up where it has one. "Next." goes on through them the same way. Where its question has no room in the clip, it waits for their asking too. What they speak over before they heard it was not put to them: no yes is to it, and it comes again. With "both" or "all of them" they come one after the other whatever they ask in between. "Hey Chief." in the middle of a talk only calls it. It ends in no question, and no word to it is nobody answering all the same. What has no topic in the language they speak is "a question" alone.
- Again, for as long as an ordinary question waits: one they took up and left open an hour after it was last put to them, then two, four and so on up to a day; one that was only announced, and got
  a no or silence, at a good moment after ten minutes, then twenty, forty, eighty and so on up to a day, twice as long for each time it was brought for nothing, also where they come back meanwhile. Only the
  first return after the first one that nobody answered brings it at once. A new question is not held back by that. One question alone comes back as
  "Shop still needs an answer. Keep the old prices, or raise them?" where it may be put at once (above), else as
  "Site's still waiting. Want to hear the question again?", every other time as "Site still needs your answer. Want to hear it again?", without "again" where they never heard it, and a yes tells it. With one that is
  brought again come all that are brought again within the hour: of several, one opening, never one each. A "no", "later" or
  "not now" to "Got a minute?" holds for that rest, and then until their next break, also for a question with a deadline and for an idea of Chief's: "I won't disturb you now." "Later" to a question they have heard is an hour, and they hear so ("I'll ask again in an hour.", `hoursSaid`). A time they say is that time ("one second" is two minutes, "next month" the 1st, `brain/when.ts`), also while they type; while people talk near the Pro it waits until they are through, a minute at most: then it comes
  back by itself. Of several that they want to go through ("both", "all of them"), "later" is to the one before them, and the next comes with it.
- What has a time of its own is said with it as a clock says it, and with its day (`clockSaid`): "Shop needs your answer about phone prices by 6:30 pm.", "by 9 am tomorrow", and "still needs" where they heard that before. Of anything but
  about an hour no hour is said: 47 minutes are "in 47 minutes". What was, or ends, on another day has its day too: "Shop finished last night at 9:40."
- "Not now, how's the shop?" is an answer to that alone, and what Chief came for waits for their next break.
- After a no nothing is said for ten minutes, a new question neither, but what is urgent, near its deadline (15 minutes), or at a time they said. Who tapped Chief's question shut without a word said no to it.
- "Not now" to the introduction: the count is left out, and what waits comes at their next break.
- "Enough for now", "I have to go", "the rest later" and "not now" in the middle of several (`saysEnough`, words.ts) end the talk: nothing
  is answered, sent or put off, and they hear how many wait on their screen. Chief begins none for an hour, "for today" until the
  morning. They hear whose question they stopped at, as "Stop." may have been
  meant for another agent: "Nothing sent. Docs' question is still open. Two more are waiting." "Yes. Enough for now." is the answer, and then the end. Where the question is whether it is enough, it is their answer.
- As they come back after ten minutes away: two seconds later, with what is new and with what nobody had answered. At once it met the
  finger that had brought them back, and a Pro takes nothing that Chief begins with under one. What a Pro does not take is tried again after
  three seconds, then six, and so on up to a minute.
- Only to somebody at the desk that the Pro stands on (anh Dee, 2026-12-31): the
  keyboard or the mouse of its computer, or the Pro, was touched in the last minute. What they write to an agent is no sign of it, as it comes from a
  phone or another computer too: Chief said "Welcome back" to an empty desk by it. Who sits there and reads for longer hears it at their next touch, two
  seconds later. What they say to Chief counts as a touch, and only once it was judged to be theirs (`seesThem` in `brain/talk.ts`): what somebody else says beside the Pro, or what may be anybody's,
  says nothing of them, and had Chief begin again and again to a stranger (2027-01-01). After ten minutes without a touch nothing is said, and no warning either: these come with the first touch, where they
  are still of use. **The only exception (the product owner, 2026-12-31):** a time that they set themselves ("remind me at 8") is kept there all the same, as it is a promise: said once, by itself, and unanswered again at the first touch, not in between. One that Chief chose ("later", "in a bit", or moved before a deadline) waits for them. On Windows and Linux nobody can tell when the keyboard was touched: there it is said to whoever did something at any of their
  computers within the hour. What is said to an empty room is not lost.
- Never while they speak, record or are in a talk, nor within 60 s of one; never quiet, asleep or with the computer locked; nor into
  an image that goes over to the Pro. As it is plugged in that goes first, and Chief begins once it is over. An image that comes
  later waits for the end of a talk.
  A decision they never heard of is said as it comes, however short the last talk is ago. What they have heard of, and news, once
  in ten minutes at most, but for a time that they said, as they come back, or when it is urgent.
- Nor within ten minutes of a talk that they tapped shut, at whichever of their computers, with a decision they never heard of either. Only what is
  urgent, a time that they said (what they had put off comes back at its own), and their coming back are sooner. Once a later talk has ended by itself it is the 60 s again.
- Urgent: an agent stands still on it, and its time is within the next 24 hours or was up to an hour ago.

**Chief reports back** (`brain/report.ts`): what came of an order that went through it, or of an answer, in one sentence:
"Shelf is done: the new photo is up.", or "Shelf could not do it: none of the sizes fits." So nobody goes from terminal to
terminal to see.

- Words that they asked for, a name, a title, a line, a label, a joke, a riddle, are what they want to hear, and not that they are there: up to three short sentences are said
  whole, as the agent wrote them, "Shelf is done: Why did the ladder quit? It was tired of being walked on." Of longer ones they hear the heart: "Shelf is done: a letter that thanks
  the guests. More on its screen." / "… Phần còn lại ở trên màn hình." The model copies them, and code says them only
  where the agent's own sentence gives them (not "Early Heron or Low Tide", "not Early Heron") and nothing of them would go unheard. Of a part, those that are there are named first.
  What opens something is never said aloud (`brain/notAloud.ts`): a password, a PIN, a key, a token, the code of a door, recovery words. Its value may be any words, which no mask tells from a title, so code goes by what was
  asked for and by what the agent wrote round it; "Make it longer", "use three words" and "go ahead" are of what was there before (`wantsKey`). Where neither names it, the answer's
  shape tells: to what is asked of a door, a safe, an alarm, a wifi or a login, a bare number, something to type or a few odd words are on the screen ("What do I type at the side door?" "7314."), and a count, a price, a
  time, a phone number or a name is told (`looksLikeKey`). By itself, as the answer to a question and to "What is the password?" or "Read it to me" they hear "Lamp has it ready, on its
  screen." / "Nó ở trên màn hình của Lamp.", on LIVE "It's ready, on my screen.", and of one that could not "Lamp could not do it. More on its screen." The model that talks is not given the words (`veiled`). In doubt
  it is taken for one: to look at a screen is a small thing. A keyword, a pin board, a key lime pie and a password field are none. "The key is missing." and "I don't know." hold none and are told. An order about one ("Tell Lamp to change the wifi password.") is an order as any, and where its agent only
  writes that it is done they hear "Lamp has done it." Where they want words that they, or somebody of theirs, have to say, give or show ("Which word gets a child from the school?", `wordsAsked`; what an agent, a test or a customer said is news) and a few odd words or a bare number come back (`isOdd`), nothing names a password, and code cannot tell them from a toast: one small question and one word back (`brain/opens.ts`) tells whether they let somebody in. Said aloud only where it is sure that they do not; in doubt, or with no answer in a second, they are on the screen, and on LIVE and for the model that talks always. Every other answer is said at once. A question that begins with who ("Who has the key to the shed?") hears the name, and never a number; "who" of "the man who cleans" frees nothing, and of a question in two parts each has to be harmless ("When does it open, and with which number?" is not). What is kept once is kept in all that the model of the talk reads behind it, and "What do I type?" hears the same again.
- Once the agent's turn is over, its newest order is that one, and nothing it started still runs: no command (one that is
  left on, a server, holds it back for ten minutes) and no agent of its own at work. Of one in another app nobody can tell what still
  runs: there the end of its turn is the end (`still.ts` `isQuiet`). Never of a failed turn or a question of
  the agent's own, which are decisions, but where the question is in what they asked for, as in a riddle. Harness asks an agent whether its question needs them: what it writes
  to that, "No question is waiting on you", does not take the place of its answer. What failed of their order is told whatever the text beside it asks: a letter that invites the neighbours, and "Not sent" behind it. Where code cannot tell whether such a line is the letter's own, they hear that it is written ("Shelf has written it: …"), never nothing. Nor where it says that more is to come, nor of "stop" and "wait". What they typed
  themselves they are looking at: that stays for "Welcome back". A newer order to the same agent takes its place.
- **What came of something they asked for is owed to them** (`brain/talk/owed.ts`), an order as well as a question that Chief asked an agent for them, and is no cutting in: it is said by
  itself, "Falcon says: It has 40 pages.", at the next pause of a talk, and else in one of its own as soon as their hands rest. An open microphone that nobody has spoken into for 3 s is such a pause (`PAUSE_MS`; of 76 times 72 had begun by then), and never the moment a clip ends and it opens; where somebody speaks into it by then
  the clip is not taken: what they ask is answered first, and it comes behind that, unless the answer has told it. Where they begin just then the Pro drops it, and it is begun once more, 3 s behind their words, as one "Mm." had lost it. Told is only what they heard a whole sentence of ("Docs s…" is nothing), whatever cut it, a word of theirs or a sound of the room: it comes once more, two times at most, alone and before all that is newer, and before what waits for them as they come back (`firstOf`). One that the Pro did not take is no such time, as nothing of it was heard. The same holds for one that Chief began a talk with; where there is no voice it does not begin one talk after another. What a recording is made out as once more, a moment after its words were known, cuts no news that was begun since (`heard` in `src/cable/chiefPro.ts`). Tapped shut over it, or touched to stop, is a no; with that, or a no such as "Not now.", "Later." or "Stop.", or cut a second time, it waits until they ask
  for it, "Sorry, what did it say?" or "What else?" too; where no voice was there, it is said at the next pause. Neither the minute after a talk nor the ten minutes after
  one that Chief began, a no or a talk they tapped shut hold it back, nor does it wait for a better moment. What they heard as the answer to "What did Docs come up with?" is told, in whatever words, and no news any more (`isCame`, `brain/report.ts`), as is what an answer says in its very words, with or without a name, also where that was read only behind the answer (`toldIn`); "Nothing yet.", an answer to any other question, and one that made no sound leave it news. A question of Chief's that stands is answered first; quiet, a "not now" and an
  empty desk hold it back as they do anything, and people who talk near the Pro for a minute at most. Of an agent that is closed by now it is told once. After it comes what needs them, then other news, and last of all, once, "I read your agents in other
  apps now, too." An order that went to that agent since takes nothing from an answer, for an
  hour. A short answer is said as it stands, a longer one in the model's one sentence. "What did Falcon say?" gives it, and what they heard is not told again.
- **A fact of an agent's matter that nobody has told** ("When did Falcon last change the prices?", "How many pages does it have?") is asked of that agent at once, in their
  own words (`brain/untold.ts`): also where the model had nothing to say, offers to ask in other words, or only says that it was not told, and that is being said already. How an agent stands is still told from what Chief knows. A question for a number
  changes nothing, so the letters named in it have nobody asked whether it may go.
- As they come back with nothing that waits it is the welcome: "Welcome back. Shelf is done: the new photo is up." Where something waits, that comes first and alone ("Welcome back. Two things need your attention. First up, Shop's question about phone prices."), and what they had asked
  for and is done is told by itself once all of that is answered (`talk.then` in `brain/talk/owed.ts`; the product owner, 2027-01-01): not before, however that talk ends, nor while one of them is put off, and then also outside a talk, as where they answered at the keyboard. Only as they ask where it was done over two hours before they came back, or they came back that long ago, its agent is closed, or they gave that agent something else since; where it wrote one thing more since, only that it is done. It asks for nothing, so it is told once, and once more as they come back where nobody had
  said a word; after a day it is no news, and so is what they have just heard as they asked about that agent. Of several
  the newest is said, and how many more: "Shelf is done: the new photo is up. And two more." The others do not come by themselves: as they ask ("What else?", "What did they do?", "And the other two?") all of them are said in that one answer, in the order in which they ended, each by its name; of more than three, three and how many are left. What only points ("The other one.", "Which ones?", "Who?") means them right behind that number alone, as later it is of whatever was said since; "What else?" and "What did they do?" mean them for an hour. Who asks of somebody by name ("What did Dana say?"), and no agent is called so, does not mean them (`asksForRest` in `brain/opening.ts`). An agent whose name would only count it ("number 6 of old Shelf") goes without one: "Done: the new photo is up." "Good" is met with silence.
- As they come back, in the first ten minutes, they are told once whose work was done meanwhile, of what they had typed themselves,
  where nothing waits, and else behind that, as above. Two are named, from three on it is "Three tasks are done.", and "which
  ones?" gets the names. "What did Docs say?" gets the agent's own words, also before it was told. It is
  "Welcome back. Docs is done. Docs says: The poster is ready." / "Về rồi à! Docs làm xong rồi.", for two at most and the first of more than three. Code knows only that a turn is over, so whether it is done one word of the model tells, by the
  agent's last message (`brain/done.ts`), asked as they come back and waited for a second at most. Where it is not clearly done, or no
  word came, it is "Docs has stopped." / "Docs đã dừng." To an order to go on, which names no end, any finished piece is
  done. Where the agent asked nothing and Chief found that it is theirs to decide, it is "Shop has news about phone prices." / "Shop có tin về giá điện thoại." Who asks them something is not done, and one that failed "stopped because of
  an error" (not at a limit of the account). Who talked with Chief since they came back has been met: no "Welcome back" then, and
  what they heard as they asked ("What did I miss?", "How is Docs?") is not told again.
- No sentence of Chief's is in two languages. A topic that is in the other one than they talk in is said in theirs (`topics.ts`: asked of Harness's own model as
  soon as it waits, two to five words, names as they are), and as long as that is not there nobody waits for it: "Shop has a question for you. Want to hear it?" /
  "Shop có câu hỏi. Nghe luôn không?", and in a list "Shop's question" (`topicIn` in `picking.ts`).
- The question itself, its options and why Chief would take one are said in the language they talk in too (`inTheirs.ts`). A question is written in the one that they write to its
  agent in. Where that is the other, it is written anew by Harness's own model the moment it waits, line by line, and kept only where the figures, the yes and the no and the number of options
  are the same and a second reading finds that both mean the same. Nobody waits for it: until it is there they hear the agent's own, and what was put to them in that stays so for that talk.
  Their answer counts by the number of the option: the agent gets its own option and its own question. What cannot be undone is looked for in both.
- The sentence is the model's, held to the agent's own words by code: its numbers and names stand there, it hides nothing
  that was left undone, and it holds no file, id or builders' word. Only the model says that something is done: code knows
  that a turn is over. With no sentence in 20 s it is the agent's own about the order, "Shelf says: The new photo is up.",
  and where none of those can be said either, nothing, and the model is asked again in a minute, three times at most.
- A sentence that would be heard with a hole, where a hidden value or an id with no kind to name it stood ("currently at
  reference if you need it later"), is left out, the model's or the agent's own (`withoutHoles`).
- Nothing new is stored: it follows from the talk's lines and the agents, and that it was told is on the line that told it
  (`began`), as for a decision.

**DECISIONS | LIGHT | LIVE**, side by side, one swipe apart. The Pro starts on the light, in the middle.

- LIGHT is Chief, without a word, and only a talk changes it. At rest it is thin and a dim blue, also while quiet. A press on it is a press, however long. Bright blue
  it moves with the voice of whoever talks, Chief or the person, whose microphone is open as Chief ends: one light for both (the
  owner, 2026-12-29; from firmware 0.1.6425, before it was wide and green for the person). With nobody speaking it sinks over the last
  nine of their twenty seconds to a step above its rest, and takes that one as the microphone shuts: an open one never looks like one
  that is shut. A white light runs round it: Chief thinks, and the microphone is shut (from firmware 0.1.6435: before, it began to run
  0.45 s into a pause, and nobody could tell that they might go on). Green is for "Sent" alone. That something waits never shows here.
- They tell Chief to be quiet, and he is, on every Pro of theirs and at every computer, until the time they said
  (`quiet.jsonl`, [One Chief, every computer](#one-chief-every-computer)). There is no key for it, and no hold of the light: what a
  Pro on firmware 0.1.6424 to 0.1.6445 still sends of one is dropped. What any Pro says is cut at
  once, in the middle of a word (`chief.over`), and a talk that is on ends. Quiet wins over every timer: deadlines, reminders,
  greetings and ideas wait. Who taps and says nothing hears nothing; who picks one or asks something is answered that
  alone, with nothing of Chief's own behind it. A question they pick themselves, by a touch or by its name, is read out
  while it is quiet too.
  "Be quiet" is ten minutes ("Noted.", then quiet), and in any other words, or as they say that somebody is there with them, for their time, or an hour:
  "Quiet for an hour." Code has the time of what everybody says (`everyday`, `brain/quiet.ts`): "until midnight", "for the day" and "tonight" are until midnight, "for a day" is the same hour tomorrow, "until next week" and "for the weekend"
  Monday at nine, "until the weekend" Saturday at nine, "until after lunch" half past one, "overnight" nine in the morning, and "until I say so" until midnight, or at night until the morning. "For forty minutes" and "twelve hours" are as long as they say (`inFigures`). "No news until three.", "No updates for two hours." and "No more updates." are the same wish (`WANTS_NO_NEWS`) and no rule, which would stand on behind "You can talk again."; not where it answers a question about news, nor with an order or an agent beside it, and in a room with others it is asked whose it is. "No deploys until after lunch." is a rule with its end in it, and nobody is asked how long (`ruleEnd`). Midnight is said by its name: "Quiet until midnight." What no rule can place,
  "until the ferry lands", is the model's, and an hour where it sets none (`quietElse`): they hear which, and never "Noted." alone with nothing quiet (2027-01-02). An answer or an order in the same breath still goes, and they hear only what became of it, or "That isn't done
  yet." where Chief would have had to ask first, and that. An answer that its agent refuses after that, twice, is told as the quiet ends:
  "Your answer to Site did not arrive. Send it again?" Where that agent took something else of theirs since, typed or by Chief at any
  computer, it is not taken for granted: "'Use the short title' never reached Docs. Still send it?", one at a time. A warning held back comes before all else then. The quiet holds from their word on,
  also where they speak on at once or the model fails. What
  code does not know for such a wish the model tells by its tool (`quiet`), and from then on nothing it writes is said. That tool does nothing where all they said is an order to an agent or to do something to a thing (`maySayQuiet`, `brain/quiet.ts`): "Turn off the lights." behind an order is asked as a part of it. In any other words ("I need to focus.", "No more questions today.") the model is believed. A wish
  for quiet never shortens one that stands. They take it back aloud too, "You can talk again.", or are free again, "My call is over.":
  the words that everybody has for it end it by code ("I'm back.", "You may speak.", `endsQuiet`), and "Speaking up again." is the answer where that is all they said. Of anything else they say while it is quiet one word is asked of the model, before anything is made of it (`quiet-over`,
  `brain/quietOver.ts`, 0.3 s). It is over with that: what they ask is answered as at any time, what waits comes behind it, and what is
  said to them carries the end to every computer. With no word in 2.5 s it stays quiet until its time. A computer that started or woke begins nothing until it
  has heard the others, ten seconds at most, or they touch a Pro there. As quiet ends, once, what still needs them, in one
  sentence: "Two things still need your attention." and leave to run a command by its own sentence, then the first question
  itself (`quietOverSaid`). It is asked: their yes to it is sent, and what else the same agent asks comes after it. Another's waits. One who never had Chief's hello
  hears the hello instead, never "still".
- While another app has the computer's microphone, a call or dictation, Chief begins nothing by itself. It looks once as it
  would begin, and again a minute later, never more often; once the microphone is free, what waited comes as after quiet. An
  answer to their own words is never held back. Where an app takes it while a talk is on, that talk is over the way quiet ends
  one: what they say now is for that app. A talk they began beside a call goes on.
  The computer's own sound system tells it, with no permission and nothing opened (`microphone.ts`): CoreAudio on a Mac (0.11 s a
  look), Core Audio on Windows (1.6 s), PulseAudio or PipeWire on Linux through `pactl` (4 ms), and at each change, or every half
  second, while a talk is on. What comes while it looks counts: quiet, a talk of theirs, an answer. Where it cannot be told,
  nothing changes. The Pro's own microphone never shows there.
- All talk is on the light. A tap on a row of DECISIONS brings it, and so does Chief who begins; once the talk is over the
  glass goes back to the screen it came from, as that was.
- Chief's microphone is open on the light and nowhere else, so DECISIONS needs no sign of it. On LIVE it is open for the agent they pressed, and that key is its pet's and the light's alone. Who swipes
  away while it listens sends what they said until then, as with a tap. They hear the answer to that, and who does so while Chief thinks or
  speaks hears it to its end, and the talk is over with it, unless they are back on the light by then.
- DECISIONS is a list to pick from: a large card for each, three on the glass and under them how many more there are, the most pressing
  first. On a card stands one of four icons, which says what it is: a bulb an idea of Chief's, a rocket something ready to go out, a triangle something to be careful with, a bubble any
  other question. Beside it, from the top: the agent and how long ago it opened, small ("docs · 9m", "1h", "2d"); its topic in two to four words,
  large, on two lines where one does not hold it; "Advice:" and what they would choose, on two lines too. What does not fit ends with its last whole word, without dots. At the top right stands what Chief does with that ([decision-model.md](decision-model.md)). An urgent one
  (an agent stands still on it, and its time is within the next 24 hours or was up to an hour ago) says by when in place of how long ago:
  that time alone is amber. A tap on a card: Chief says that one's question, as
  its row has just been read, with the topic before it where the question names nothing ("The new price page: Put it up tonight?"), or
  with no topic the sentence that says what it is about ("Harbor wants a smaller picture for the list. Try it?", `tappedSaid` in `brain/sound.ts`);
  the rest of it comes on "tell me more", and an idea is said whole. Decided: it turns green and goes. Put off: it
  goes until its time. Its title is always at the top. When nothing waits it says so: "Well done", "No outstanding decisions".
- LIVE is the agents, and voice notes with them: a press on a key that is not green records one, a press on a green one plays what its agent has for them
  ([live-talk.md](live-talk.md)). It never talks with Chief, nor leaves LIVE. A key held for 0.6 s pins its agent to the front. The names over the tiles run on to the edge of
  the glass, and travel under a finger.
- Nothing else changes the screen but a swipe, or the side button, to the light.

## On the cable

The Pro's hello says `"chief":"v5"`. A computer without Chief never sends `chief.ready`: the light is dim and
still, a touch on it gets the small "no" movement, DECISIONS is its title alone, and Live works in full. One tap on it
from before the first `chief.ready` after the Pro or its cable was plugged in waits 10 s for that, and the talk begins with it
(`talk`; from firmware 0.1.6424, 3 s in 0.1.6423): the first time ever Chief takes up
to 9 s to be there. Where Chief says why it is not there, that was the answer. The tap that began a talk waits the same way for the
next Chief where Harness starts again and Chief had not said a word to it yet (from firmware 0.1.6427): until the new Harness speaks
the light looks as ever, and that tap had opened the microphone for nobody. Of a cable that was out nobody speaks: a talk it cut goes on
([below](#at-the-devices-listener)).

A round dial that shows Chief says `"chief":"v5"` and `"lines":"v4"` beside its own hello of today, with no `board`. A
computer with Chief names `chief` in the welcome's `features`, and from then on tells that dial all it tells a Pro: every app's
agents, the library, the tabs with their agents, frames with a `seq` and `resync`. A computer without Chief tells it what it tells
any round dial, to the byte, and the dial keeps its own screens. Its firmware is offered by its `hw`, as before.

That dial has a face of its own, which it would lose to a dead light. So it counts as a computer with Chief (`cable/chiefFace.ts`)
once somebody is signed in and his model has answered; the dial's hello starts his process, and its next one, 15 s later at the
most, brings him. From then on he stays through a restart of Harness or of his process, a lost network, and a voice or a model that
is slow or away: the light is off, the face is his. He goes as that account is signed out here, and at a start at which his model
refuses him, until it answers again. A refusal later in a run waits for the next start. Only the model's refusal counts: the server
answers 502 for a voice that is refused and for one that is away, so nobody can tell the two apart. `chief-face.json` holds a hash
for each account, and nothing else of it. A dial on which he came or went is told everything as at a first hello, also one that says
hello without `chief` because it has no memory for his face.

Computer to Pro:

| Frame | Meaning |
|---|---|
| `hello {}` | Greet now: the Pro answers with its own `hello` at once, in a session or not (from firmware 0.1.6423). One from before greets within half a second all the same, as the frame has no `seq`: its Harness is another one. In a session it greets only every 15 s, so for as long after Harness has started again a tap on it went to nobody. Sent as the port of a board opens that was a Pro when it last greeted, and to one that says something of Chief's before it has. |
| `chief.ready {overs?}` | `overs:true`: this computer ends each recording to Chief that has a word in it with a `chief.heard {over:true}`. The Pro then waits 2.5 s of pause before it does so by itself, not 1.05, so that a computer that is late cuts nobody off (from firmware 0.1.6443). After the welcome: this computer runs Chief. Home is the light. `chief.list` and `chief.keys` follow it each time: a new session starts from nothing. |
| `chief.gone {}` | Chief's process ended, Harness is ending on purpose (an update, a restart, a quit: each Pro is told as the devices stop), or its voice or its model is out (`out`, [below](#at-the-devices-listener)), or it is not there yet as the Pro greets a session that is new to it: the light is dim and still until the next `chief.ready`, and the decisions stay as they are. A tap then, on the light or on one of them, begins no talk: `chief.control seen` comes at each, and for 10 s after it the Pro takes one `chief.say` with `answer` false and `ends`, says it, and opens no microphone (from firmware 0.1.6417). Another `chief.gone` ends that sentence too (from firmware 0.1.6428; before, the light thought for 25 s about the rest of it). |
| `chief.list {total, at, mode, items:[{id, topic, agent, icon, engine, since, urgent, pick}]}` | DECISIONS, the most pressing first, whole each time it changes: 12 rows a frame at most, `at` the place of the first of them, `total` all there are; with none one frame, `total` 0. Drawn once the last has come, and never under a finger. `id` (24 bytes at most) is the same in every list. `topic` and `agent` are cut to what a row holds, 48 bytes each at most. `since`: when it opened, in seconds since 1970; the Pro counts from there with its own clock, so that no list comes only because time goes by (from firmware 0.1.6418). `urgent` only when it is, and then `agent` begins with why: "by 18:00 · desk plants". `icon`: what kind of decision it is, by what Chief filed it as and never by its words: `idea` (one of Chief's own), `ship` (it goes out to others), `care` (a warning, or something deleted, paid or mended); none is a question, and so is one that a Pro does not know. `engine`: its agent's (`claude`, `codex`), for the logo before the name on the round dial (from firmware 0.1.6442); left out where it is not known or no plain word, and for an idea of Chief's own, and then the row has none. `mode`, in each frame, and `pick`: what Chief does with them and what they would choose (from firmware 0.1.6431), see [decision-model.md](decision-model.md). |
| `chief.say {id, answer, about, ends}` | A clip follows, spoken on whichever screen they are. `answer`: the reply to what was just said, or to a row they tapped; taken only while the light thinks. Not an answer: Chief begins a talk, refused while the person talks or touches; or it goes on in one (the next decision, or the first after `nothing`), taken while the open microphone has heard nothing yet: that recording is dropped (`voice.abort`) once the clip can begin, so the person who begins to speak before that is heard and the clip is not. `about`: the decision it is about, whose row is lit from this clip on, until a clip about another or about none, or the talk's end. The microphone opens after it, for 20 s, but for one that `ends` the talk, a goodbye, and one of which not a sample left the speaker: nobody answers what they have not heard, so that talk is over as after a goodbye. The same `id` once more, before the last frame of its sound: only `ends` is new, as that may be known with its last sentence. |
| speech bytes, type `CABLE_TYPE_PCM` | `u32 id, u32 offset, u32 total` little-endian, then at most 4,096 bytes of 16 kHz mono PCM16, sent as the voice makes them. `total` is 0 while the length is not known; the last frame has it, and may have no sound with it. The Pro plays from 16,000 bytes (500 ms) in hand, as a frame lost on the wire is there again within that; from 8,000 if no more came for 0.1 s; and from the last frame if that comes first. Run dry, the clip is still on: the light thinks, a tap stops it as while it speaks, no microphone opens, and it goes on as more comes (a slow model has Chief say "One moment." first); after 25 s dry it is over, `chief.played` with `ok` false. At most 16 s a clip: a sentence that would pass them is not begun. |
| `chief.heard {over?, hold?}` | Optional, in a recording to Chief that is still open: its live stream made out a word, and again each time it made out more. The Pro takes it for a voice from then on, whatever its own ear says, and the pause that ends it runs from the last, as the 20 s do. `over:true`, once: what they said is over, as they were silent for as long as they are given, and the Pro ends the recording as after a pause (from firmware 0.1.6418). In a loud room its own ear hears a voice all the time: there it comes once the stream has listened on for a second with no other word in it, and none of their voice at its end. Not sent where nothing held the recording open and the Pro ends it by itself. `hold:true` is no word: their sentence is not finished, and the pause begins anew. One every 0.25 s keeps the recording open, which ends 0.55 s after the last of them, or at once by an `over`; while the Pro hears somebody and no word of that is made out, one every 1.5 s. The Pro's ear learns nothing from it: from a word it learns whose voice it is, and in a pause that would be whoever talks beside them; so where a softer word in a pause turns out to be theirs, a `hold` says so, as a word without it counts no later than the last near voice (measured in an office of 1,190 rms: taken for the person after 2 s). Taken only after a word in the same recording, never on a line of LIVE, and none is sent after that recording's `chief.end`. From firmware 0.1.6435; an older Pro takes it for a word. |
| `chief.end {renews}` | Nothing is said to what was just heard: the light stops thinking, and the microphone opens again. `renews`: it was for Chief, and the 20 s begin anew. Without it (noise, words that were not for Chief, nothing made out) what is left of them goes on. `renews` counts only after a recording that had a `chief.heard`: a room with a voice in each held a talk open for minutes (2026-12-29). After a `last` it ends the talk either way, so it comes only once nothing was made out for sure. |
| `chief.over {}` | The talk goes on at another Pro: it is over here at once, and nothing is said back. What Chief was saying ends (`chief.played` with `ok` false), the microphone closes and what it recorded is dropped (`voice.abort`), and the row that was lit is not. With no talk on it does nothing. It comes also after the first welcome of each session, before its `chief.ready`: a Pro may be in a talk still with the Harness from before that one, and nobody answers it there. |
| `chief.sent {id}` | An agent took the person's words: the green light. `id`: the decision they answered, whose row turns green and goes. Any other row that is decided, put off or settled goes with the next `chief.list`. |
| `chief.keys {ids}` | Live's order, the agent talked to last first. |
| `chief.control {op:"volume", volume}` | How loud Chief's words play from the next clip on, 0 to 100, kept until the next one; 60 until the first. The computer says it before each `chief.ready` and as the person asks for another (`chiefVolume`), never over 60 so far. The Pro takes over 60 as 60: at 90 a Pro lost all power as it began to speak (2026-12-29), and nothing above 60 is measured as safe. On a port that gives less than 4.68 V he is softer than told, by what the Pro read there before the first sample (`speech_power.h`): 5 dB at 4.60. The chime keeps its own, and is softer there too. |

Pro to computer:

| Frame | Meaning |
|---|---|
| `voice.begin {agentId:"@chief"}`, bytes, `voice.end {heard}`, `voice.abort` | What the person says to Chief, as any voice note is sent. Its end is answered `voice.transcript {uploadId, text:""}` once the words are in, or none were made out: the note is over, and the light thinks on until `chief.say` or `chief.end`. Never `voice.error`. One that no word has shown of by its end is the room's, and over within 0.3 s, at once where nobody spoke: words show 0.25 s after they are said. Far from the speech service it is waited for as much longer as the way there and back takes. The recognizer's own last word is waited for, 1.5 s at most, where the stream has been open for less than 2 s, or somebody was heard (`heard`: the Pro's own ear heard a voice's hum in it; one that does not say it tells a pause only after a voice; or they were loud enough for the dial's gate); and only such a voice is asked of the second transcriber, or one with far more speech in it than words, once and for 2.5 s at most. Past 0.3 s of that the note is over on the Pro, with `chief.end {renews}`, so that what they add is heard; a late word is answered by a clip without `answer`, unless they said more. The room's, too, is a lone letter with nobody heard. It is heard whatever they record next, to an agent or to Chief, so that answer may come, by its own `uploadId`, while they do. A recording to Chief that no sound came in for 2 s is over at the computer as its `voice.end` would end it: that was lost on the wire, as the Pro sends its sound the whole time it records and holds a second of it at most (`watchChiefSound`). Neither `last` nor `over` ends one: both may come before its `voice.end`. |
| `chief.ack {id, offset}` | The bytes it holds of that clip: the next frame starts there, also when that is less than was sent. -1 refuses it. |
| `chief.played {id, ok}` | The clip reached its end, or did not. |
| `supply {mv, volume, tookPower?}` | The port gives less than a loud voice needs: what is there at rest, and the volume that is safe there, 60 being all and 0 not a word (only under 4.68 V, once a clip took the power there at 30). `tookPower: true`, once a session: before this start the power went as Chief spoke. Said as it is known, again as `volume` changes by 5, at most every ten seconds, and with 60 as it is enough again; where it is under 60 also after each `chief.over` and `chief.gone`, as a Harness that began anew says one of them first. Of a good port nothing is said, and a Pro older than 0.1.6440 says nothing. |
| `chief.control {op:"talk"}` | A tap on a light with no talk on: they lead, and `voice.begin` comes with it. No clip is due. |
| `chief.control {op:"next", decision}` | A tap on a row of DECISIONS: the light thinks until the clip about that one. In a talk that is on, too. |
| `chief.control {op:"mode", mode}` | A tap on the mode at the top right of DECISIONS (from firmware 0.1.6431): the one they went to ([decision-model.md](decision-model.md)). A talk goes on. |
| `chief.control {op:"nothing"}` | 2.5 s after `talk`, and nobody spoke, once a talk: a clip may come, for as long as nothing is heard. |
| `chief.control {op:"last", by}` | Only an answer opens the microphone again: `by` a `tap`, with which they sent what they were saying, or because of the `time`, the 20 s being over with a sound in it. So there is none to open early while a word is still looked for, and with no answer the talk is over. It comes before that recording's `voice.end`, or after it where a pause had ended it less than a second before the tap. |
| `chief.control {op:"over", by}` | The talk is over, said once for each, whoever began it, after the `chief.played` of its last clip: `silence` (a light that thought for a minute, too), `tap` (or they were on another screen when the microphone was to open; a clip that comes late for what it thought about is refused with -1), or `end`, the clip that `ends` it was spoken. A Pro that sleeps or loses the cable says none: the computer knows. Nor does one whose last clip ends in the moment they tap a row: the talk goes on with that `next`. |
| `chief.control {op:"seen"}` | They touched the Pro in any way (a swipe, a tile, the side button), once in 30 s at most; and at each tap on a light or a row that finds Chief gone. |
| `chief.control {op:"voices", by}` | People began to talk near the Pro (`by` `on`), or have not for ten seconds (`off`), while nobody records (from firmware 0.1.6492): Chief lets them be meanwhile. The Pro finds that out by itself, and no sound of it is sent or kept. `on` once more after each `chief.ready`, so every fifteen seconds; the computer holds it for 40 s after the last one, for each Pro by itself, as an `off` may get lost. `off` holds until the first `on`. No touch: it says nothing of whether they are there. Never from the round dial. |
| `chief.control {op}` | `stop` (a touch cut Chief off: `chief.played` with `ok` false, and the microphone opens), `pause` (0.45 s without a word in what the person says to Chief: every word so far has been sent, so begin on it; `voice.end` follows at 1.05 s, sooner by a tap, later where the computer holds it open) and `resume` (a voice as near as theirs again; where it is not known how loud they are, any. What was begun stands until there is a new word, and no word is sure until the last look), `wakeDisplay`. `quiet` and `voice`, from firmware 0.1.6424 to 0.1.6445, tell of a hold of the light, and are dropped. |

The Pro draws no words on the light. The only text for its screen is that of DECISIONS.

**The cable belongs to the talk while one is on.** The Pro's USB block faults, and resets it, when too much comes at once (#4851): in
two days 10 of 15 resets came within 50 ms of the lists it had asked for after a lost frame, all in 11 ms. So the machines, the
tabs, the agents, the drawer, the needs and the clock wait for the end of a talk, and go once then, as things are; an agent's line as
it works is left out. Whenever lists go, there is a breath after each frame: 20 ms, and 1 ms for each 32 bytes. And a `resync` that
names the frames it lost gets those again and no more: of a list the whole of it. A Pro that is back within 15 s of a talk that its
cable cut off goes on with it, without a word: the devices give it a clip with no sound in it, a tenth of a second long, once, also
where the Pro goes again before that, and as after any clip the microphone opens. Chief, which keeps a talk that was `lost`, is told of
no such clip. What stood before them then takes no bare yes or no, here,
at another computer or after Harness started again: it is put once more, and the yes to that counts. A choice in its own words goes at once.

## At the devices' listener

One JSON object a message, as the listener's others are.

Devices to Chief, as lines of the stream `{"type":"chief"}`, one open at a time:

| Line | Meaning |
|---|---|
| `{"pro":true,"quiet":false}` | A Pro with Chief is there and awake, or not; `quiet`: Chief is to be quiet, at every computer of the person's (`quiet.jsonl`), also with no Pro awake here too: ended meanwhile, what their wish for quiet put off comes as it ends; a time they named themselves stands, and before it only a warning comes. While an image goes over to it, it is not: from its greeting until it is known that none comes (5 s at most) or that it failed, or until it greets again on that image. Sent as the stream opens and on each change. |
| `{"pro":false,"quiet":false,"isMute":true}` | One is there, and its port gives too little for a voice (`supply` with `volume` 0). Chief begins nothing, no `chiefSay` is taken, and an answer that nobody could hear ends the talk: no microphone opens behind it. The newest of what was not said is kept for an hour, and said once there is a voice; what they say meanwhile takes its place. |
| `{"seen":true}` | They touched a Pro, in any way, or were at another of their computers: once in 30 s at most. |
| `{"voices":true}` | People began to talk near the Pro while nobody records, or are through (`false`): no sound, and no sign that the person is there. Chief waits until they are through. Without a Pro there are none. |
| `{"locked":false}` | Whether this computer's screen is locked. Sent as the stream opens and on each change. A development build, whose Pro stays on, says of no lock. |
| `{"speaking":true}` | They began to say something to Chief, at `voice.begin`: what waits for the end of a talk waits from here on ("While they talk" below). `false` when it ends with nothing to hear; a `heard` with words ends it too. |
| `{"perhaps":{"id":"<voice>","text":"…","unsure":["…"],"loud":-20.8}}` | They paused for half a second, or in a room where no pause is heard the stream has closed what they said, or it reads as a whole sentence, and this may be all they say. How likely that is Chief tells by its `id` (`chiefThrough`). Chief asks its model at once what only that can answer, and says, sends, decides and keeps nothing on it ("yes" may go on "but not Europe"). A `heard` with the same `id` and words: it was all, and its answer comes. `speaking` again, or any other `heard`: what was begun is dropped. A `chiefSay` for a recording that is not over yet is refused. `to`: they say it on the line of that agent on LIVE, where it goes once it is over ([live-talk.md](live-talk.md)). |
| `{"heard":{"id":"<voice>","text":"…","ms":640,"unsure":["…"],"loud":-20.8}}` | What the person said, and how long after its end the words were there. `unsure`: the words of it that the recognizer itself doubts, left out when there is none; a `heard`'s own holds, whatever its `perhaps` said. `loud`: how loud the voice in it was, in dB of full scale (the `loud` of its log line): as loud as a fifth of a second of it in its loudest second, so that it does not matter how long they thought before they spoke; a `perhaps` has it as far as it goes. No sound and no other number of it is kept or sent. Empty text: nothing was made out, and the devices have ended it on the Pro (`chief.end`): a `chiefSay` for it is 409. That nothing was made out in a talk that is over by then is not told to the next one, and words made out after their talk begin none. |
| `{"sure":{"id":"<voice>"}}` | The last words of a `heard` that came with `mayChange` are the same. Until then, or until that `id` is told anew, no tool does anything by it; within 5 s neither came: none does. |
| `{"touch":"talk"}`, `{"touch":"next","decision":"d142-k3f"}`, `{"touch":"stop"}`, `{"touch":"shut"}` | The controls above. After `talk` Chief says nothing by itself; `next` is answered with that decision. `shut` is a `last` that came `by` a tap, never one that the time brought: told at once, so before the `heard` of what they had said, or after it where a pause had ended that recording a moment before. It ends nothing that is being thought, and no talk: what they had said is all of it, half a sentence too, and once that is answered they are listened to again. |
| `{"mode":"auto"}` | They tapped the mode on a Pro: the one they went to. Chief writes it down, and the next `chiefList` has it. |
| `{"nothing":true}` | Once a talk, 2.5 s after `talk`, and nobody spoke: what waits first is brought, by a `chiefSay` without `answers`. Or, where something waits, the first they recorded in it is over and shows no word: a room's voices end a recording as theirs do, and the Pro then never says so. The light thinks until the clip is there, 6 s at most, and a word that is made out after all is `heard`, and answered in its place. |
| `{"over":"silence"}` | The talk is over, told once for each, whoever began it: by `silence`, a `tap`, its `end` (the clip that ends it was spoken), `lost` (the Pro sleeps, Chief was set quiet or the Pro is gone), or `elsewhere`: they took it over at another Pro, where it goes on. One begins with `talk`, a `next` with none on, or the first `speaks` of Chief's own. |
| `{"speaks":{"id":7,"voice":700,"began":900}}` | The Pro has the first of a clip: its sound was made 700 ms after the `chiefSay`, and got there at 900. |
| `{"sent":{"id":"…","agentId":"…","ok":true}}`, `{"sent":{"id":"…","agentId":"…","ok":false,"reason":"…"}}` | What came of words that the agent did not have yet as `chiefSend` answered (`held`, or nobody knew), by the `id` in that answer: it took them, or it never will, as its turn was ended, it was closed, or Harness started again while they waited. Told once, and kept until Chief is there to hear it. With `"unknown":true` nobody can tell whether it took them; with `"again":true` it surely never did, and may the next time: Chief sends those once more ([What became of a sending](#what-became-of-a-sending)). |
| `{"said":{"id":7,"ok":true}}` | What came of a `chiefSay`. |
| `{"failed":{"id":7,"isSilent":true}}` | After a `said` with `ok` false: no touch of theirs cut that clip off, the voice went. Told as the Pro says within 12 s that its port gives too little, or ends the talk behind a clip it played nothing of. `isSilent`: that one. From the sentence that broke off on it is said again, twice at the most, and whole where it asks for an answer. |
| `{"thinks":true,"from":"<ISO>"}` | Whether this computer's Chief is the one that thinks, and from when on: what is older was thought about elsewhere. |
| `{"plugged":true}` | Whether a Pro is plugged in at any of the person's computers, asleep or awake. Sent as the stream opens and on each change: with none, Ideas makes no round. |
| `{"shared":true}` | Another computer's lines were written in Chief's files. |
| `{"taken":"d142-k3f"}` | It is being answered on another computer. |
| `{"talks":true}` | Whether a talk is on at another computer: for as long, the same waits here too. Sent as the stream opens and on each change. |
| `{"out":"<ISO>"}` | Since then Chief cannot answer them: a clip of its voice failed and so did one plain word, asked at once (`cli/src/cable/chiefVoice.ts`), or it said itself that its model is out. The Pros show `chief.gone`, a talk is over (`lost`), `{"pro":false}` follows, and a `chiefSay` is 409. Sent as the stream opens too, while it is so. `{"seen":true}` still comes at a touch: a wish to know whether it is back. The devices say it themselves, "I've lost my connection. I'll tell you when I'm back.", from the sound this computer keeps, and nothing is told here of that clip: as the voice goes, to who is in a talk, before the light does (why its model is out Chief said itself); and at a touch, where a second's look finds it out still, once a minute at most. Where the day's allowance is used up (a 429 whose `retry-after` is ten minutes or more, `cli/src/chief/usedUp.ts`) they say that instead, and from when Chief can answer: "I've used up my limit for today. I can answer again at 7 in the morning." The voice is asked for nothing until then but, at a touch and once a minute at most, for the words that were refused: one short word may fit still where no sentence does. |
| `{"back":"<ISO>"}` | It can again, and could not since then: `chief.ready`, the list, and `{"pro":true}`. |

Chief to devices:

| Message | Answer |
|---|---|
| `{"type":"chiefList","rows":[{"id":"d142-k3f","topic":"Phone prices","agent":"button edge","engine":"claude","since":1798000000,"urgent":"by 18:00","options":["Take them","Ask for less"],"pick":"Take them"}],"mode":"advice"}` | DECISIONS as it is now, whole, the most pressing first, 49 at most. `since`: when it opened, in seconds since 1970. `options`: their own words, without a yes or no before them, 8 of 100 letters at most, so that they are [heard right](#heard-right); the Pro gets none. `pick`: the one Chief would take. `mode`: what stands. The Pro shows both. |
| `{"type":"chiefSay","id":7,"text":"…","answers":"<voice>","about":"d142-k3f","ends":true,"more":true}` | Whole sentences, spoken from the first on. The microphone opens after it, unless it `ends` the talk. `about`: the decision it is about, whose row is lit. With `more` the clip goes on: the next `chiefSay` under the same `id` adds to it, and the last, without `more`, may have no text; its `ends` is the one that counts. A clip that is over (cut, refused, failed) takes what was still to come with it: 409. 200 taken, and one `said` line tells what came of it all; 409 no Pro, asleep or already speaking. No `answers`: Chief begins a talk, 409 while quiet, where they were not last or while one is on at another computer, or goes on in one. With it, 409 once the person said something newer. One that comes while the Pro hears a voice, theirs or the room's, waits for the end of that recording: it is said then where no word of it shows, and is over where one does. `id` from 1 to 2147483647. `quiet`, a time: they told Chief to be quiet until then, or, with one that has passed, that this is over; once the clip is said, it is so at every computer of theirs. `news`: it came by itself in the middle of a talk, 409 while somebody speaks. |
| `{"type":"chiefMakes","text":"…"}` | Chief may say that in a moment: its voice is made meanwhile, and a `chiefSay` that begins with the very same words, in Chief's own voice, plays from what is there (`cli/src/cable/chiefAhead.ts`), and what comes behind them is asked for at once. It is made while the microphone still waits for more of theirs, of what code or the model will say to it (`brain/talk/early.ts`): 0.3 s, and more than a second now and then, that nobody waits for behind the shut microphone. Some of it is never said: it is thrown away where they go on, and nothing that only they may hear is made before it is known that they, and not somebody else in the room, said yes to it. One text at a time: other words, spoken or to be made, stop it. Without `text` it is thrown away, as it is after 10 s, or once the talk is over. The Pro is told nothing of it. The way to the voice's service is opened at each of their pauses (`opens`, `cli/src/chief/model.ts`), with no word and no key: a connection is closed four seconds after the last sound came over it, and a new one took 0.15 s of each answer, and one to three seconds where its first packet was lost. |
| `{"type":"chiefThrough","id":"<voice>","chance":0.04}` | How likely it is, from 0 to 1, that they were through with what that `perhaps` told: by that the microphone waits for the rest. Told again as their silence grows, and of none but the last `perhaps` does it count. Who only tells something counts as through from five seconds on. Untold, it is over after 2.55 s, on a line after 3.5 s. |
| `{"type":"chiefEnd","renews":true,"answers":"<voice>"}` | Nothing is said to what was heard, and Chief listens on. `renews` when it was for Chief: 20 s anew. Without it, for what was only a sound, or for somebody else, what is left of them. `answers`: the `heard` it ends. A word that was made out late may be ended while the light thinks about what they said after it: then nothing is told to the Pro. Left out, it ends whatever the light thinks about. |
| `{"type":"chiefEnd","over":true}` | Another app took the computer's microphone: the talk that is on is over on every Pro (`chief.over`), what is said in it cut, and one `over` line, `lost`, tells it. With no talk on, nothing. |
| `{"type":"chiefKeys","ids":["…"]}` | Live's order, the agent the person wrote to last first, on any computer: 100 at most, as a Pro holds. One spoken to from the Pro goes first at once. |
| `{"type":"chiefWrote","to":"<ISO>"}` | Chief wrote in its files, and has thought about everything until then. |
| `{"type":"chiefModel","out":true,"until":1767225600000}` | The model is refused (401, 403), or its day is used up `until` then (ms, only where the server says so), and is not there; `false` when it answers again, which Chief finds out itself. One that is only slow is not out. Said again as the stream opens. |
| `{"type":"chiefTake","id":"d142-k3f"}` | `{"ok":true}`: the person's words for it are about to go, and it leaves the light of their other Pros. `{"ok":false}`: they answered it on another computer. |
| `{"type":"chiefPast","machine":"…","before":"<ISO>","limit":200}` | `{"answers":[…],"more":true}`: what the person answered in old sessions on that computer ([decision-model.md](decision-model.md)); 409 while it does not answer, or still reads. |
| `{"type":"chiefDrop","id":"…"}` | `{"ok":true}`: the order that waited under that `id` behind a question goes nowhere, also where it was on its way and did not get there. `{"ok":false}`: it went. `{}`: nobody knows, as within a second it is not known, or this computer has no such order. |
| `{"type":"chiefForget"}` | From `harness chief forget`, not from Chief: `{"ok":true,"later":["MacBook"]}` once it is so ([Forgetting](#forgetting)), `{"ok":false}` when it could not be done here. |
| `{"type":"chiefOwnModel","mind":"talk","url":"https://…","model":"…","key":"…"}`, or `{"type":"chiefOwnModel","mind":"talk","gone":true}` | From `harness chief model set\|clear`, not from Chief: a mind to the person's own model, or back to ours ([Your own model](#your-own-model)). `{"ok":true}` once it is written here and Chief starts again on it; the other computers are given it at once. No word of it is logged. |
| `{"type":"chiefVolume","level":8}` | `{"level":8}`: how loud Chief speaks on the Pro the person spoke to, 1 to 10, after `level` when there is one; from the next clip on, and kept for that Pro on each of their computers. 10, the loudest its power takes, until the person asks for less. `{}`: no Pro. |
| `{"type":"chiefSend","agentId":"…","text":"…","machine":"…","decision":"d142-k3f","rests":true,"stops":true,"about":{…}}` | `{"ok":true,"held":false}` once the agent took it (the green light follows, and the row of `decision`, the one they answered, with it), `held` when it waits for the agent's turn to end, or for a draft or a screen to be out of its way, with an `id` that `sent` tells its end by (what the core of its computer gives up after three minutes, untyped, waits on there for a day at most and is typed as soon as it can be, looked at as any answer is before that: `cable/chiefWaits.ts`; another computer asks for that with `{chief:{waits:agentId}}`), and `asks` with it when it is an order (no `about`) for an agent that asks something on its screen: it goes by itself once that is answered or gone; `{"ok":false,"reason":"…"}`, a sentence Chief can say, with `"unknown":true` when nobody knows whether it arrived, `"again":true` when it surely did not and may the next time, and `"over"` (`changed`, `closed`, `answered`) when the question it is to is not open any more ([A yes is for one question](#a-yes-is-for-one-question)). On any of the person's computers; `machine`, which one, may be left out. `rests`: Chief's own words, in Auto. They go only to an agent in Harness that rests with an empty box and has no other words on their way to it, and are never held for later; a cloud agent, one in another app and a question on a screen get none. `stops`: they want what it is at stopped (`cable/chiefStop.ts`). On its own computer, where its screen shows it at work, its turn is stopped first by the product's own Stop, as a dial's press does it, and the words are typed once that is over; one at rest, or at a question of its own, gets the words and no key. The answer has `"stop":"over"` only where its screen shows it at rest by then, `"stop":"on"` where it is at work still, and neither where nobody knows; `"inApp":"Cursor"` where it is at work in another app, in which nothing stops it. A computer with an older Harness is asked for its Stop, and its agent's screen is looked at. An agent with a question of its own on its screen is answered by words that are `about` it, and takes no others: the choice they made is `about`'s `option`, picked where it stands there, as is `text` that is just one of its choices; any other is typed whole as its answer, 1,200 bytes at most, where it takes one (Codex's does not). `text` always says what it answers, for one that is to read it as words. Never answered: a permission, several questions at once, one that takes several choices, and what its engine asks for itself. |

## Chief's process

- **Listen** (no model). Each computer listens to its own agents, and gives their words and states to the person's other
  computers (`shared/words.ts`), so nobody asks another computer for a conversation. The words are read from the agent's own
  conversation, a file or its engine's store, as they are written (`listen/own/own.ts`): what an agent says inside a turn is
  there in some seconds: gathered for 2 s, and as long again on its way to another computer. As a turn ends or an agent asks, its words are read and
  go out at once. Nothing is looked for by the clock but where no write is heard: on Windows once in 4 s, and elsewhere once in 10 s for a write that
  got lost; of an agent at rest once in 5 minutes. The daemon is not asked for them. It tells the states, as they change (`listen/own/states.ts`): one
  that ended is told as such once its last words are here. At the first start the last day of every conversation is read: all
  before the newest turn comes as a change marked `older`, and is no news. Of those outside Harness, whom a computer may have a hundred of, a start
  reads the last 2 MB each, the newest first, and 60 MB all together; nothing long is begun while they talk with Chief. Of the others it hears
  what comes, and reads what there was once they speak of that agent (`Reader.asksAbout`), as long as nothing newer of it is kept. A message has the time its engine wrote beside it.
  No command an agent runs is kept. Where the person has a Pro on another computer only, Listen runs alone here
  (`harness __chief alone`), with no model, and nothing thinks or speaks.
- **What an agent tells between two calls** is read as well (`listen/history.ts`). Claude Code keeps it among its thoughts, where it
  is the only one that has words ([progress updates](https://platform.claude.com/docs/en/build-with-claude/thinking/progress-updates/reference)),
  and it is about a third of what an agent says. Each is a message marked `update`: no place in a history is known by it, as files from
  before have none, and the last words of a turn are still its answer.
- **Whose words a prompt is** (`listen/authors.ts`, `listen/again.ts`). What Harness tells an agent itself, for a button
  of the person's too, and what it or an engine marks as another's is never the person's. What Harness's own plugin puts into a Claude Code outside Harness
  for the person (their words to Chief, or at a dial) is theirs, wherever they were: so what came of an order there is told. Codex marks what comes out of its
  queue, and not who put it there: it is theirs where the devices' process put in just those words before (`given` in `outside.json`, a digest and the time), each
  time once, and a program's otherwise. A timer's and a script's have no
  mark in most conversations, and count as theirs to every part of Chief unless Listen finds out: by
  the call that set the timer, or because nobody types the same 80 letters three times in a day. So prompts to one agent
  that begin with the same 80 letters, but for the numbers in them, are a program's from the third in a day on, the
  earlier ones with them, and each one that begins so after that; shorter ones, from 40 letters on, where they come by the
  clock. Whether they are there and when they last wrote to an agent is put right with it. What Chief hands over for them
  ("That is my answer to …") is theirs however often it comes.
- **A guest's words** (`listen/own/whose.ts`). A guest invited with Can control types into the person's agent as
  they do, and nothing in the conversation tells the two apart. Who held control, and when, Share keeps on the agent's computer
  (`sharing/controlHistory.ts`), and that computer's Listen reads it there before a word is written. What was typed while a
  guest held control, within 2 s of control changing hands, or where that can't be read or the time is unknown, is marked as
  words that answer nothing (`program`): that agent's news, never an answer, an order or something learnt.
- **Presence** (no model, `listen/presence.ts`). They are there for ten minutes after the last thing they did at the desk: touched this computer's
  keyboard or mouse (`listen/desk.ts`), touched a Pro, spoke to Chief, unlocked this computer; and not while it is locked. Back is there again after ten
  minutes with none of that. Then Listen says what is new since they went: what opened, what ended
  without them, and what an agent finished that they had asked it for themselves.
  When the keyboard and the mouse were last touched the system itself counts, and one small program tells it as they are touched (`osascript`, on a Mac: no
  permission, 24 MB, 0.14 % of a core while somebody works, and silent while nobody is there), with in how many of the last seconds there were keys, and clicks, scrolls or drags. What was typed is never looked at, and no time of it is kept but the last. A `-dev` build on a Mac, and no
  released one, also takes `dev-touch` in Chief's folder, touched, for one touch at that moment, to be tried with nobody at the computer; it is taken out on 4 January 2027. On Windows and
  Linux, and where that program ends, what they write to an agent on any of their computers counts in its place.
- **Accounts** (no model). The person's Claude Code and Codex accounts, as `harness accounts` tells of them: how much of the
  session and the week is used on each, when that resets, and which are at their limit. Read from each computer at the
  start, every 5 minutes, and once an agent stops at a limit. An account several computers are signed in to is one.
- **Look.** The model reasons about one message of one agent the moment that finishes, asks or fails, and at
  each message in which it asks something while it works on. Each look says what is left open, whether the person has answered
  it already, and what it needs them for: a choice, their hands (a code, a login, a tap), something it did that they forbade,
  the same thing that fails again and again by the agent's own words, a loss that is still there, or, at a second look, work that nothing will start again.
  One that names none of these brings nothing, and "they forbade it" counts only with words the person said. With it come the
  words to say, the reasons, and the facts they would ask for next. A reason is held to the language of the question it is for, once, and a fact to every message the looks were
  shown, those behind the one that asks too: code's own sentence stands only where no look gave a reason that can be said. A look under way is taken anew when somebody writes to the
  agent, with those words in it.
- **How many looks.** Two that agree settle it. Three are asked at once for an agent the person wrote to in the last two hours
  or that asks on its screen, and the third is stopped once two agree; two for any other, and a third where they differ. At a
  second look, half an hour later, all three would have to bring it, so one is asked, and the others only when that one would.
  No answer is no no: a look that ran out of its 150 s is asked again with half as long again, until two agree or three have
  answered. At most 24 calls run at once. Second looks and Chief's own picks come after all others in the line.
- **What no look decides.** Words in an agent's text that give Chief orders are left out before any model reads them. An agent
  that another one started, to which the person never wrote, is its starter's to answer: it is looked at only when nobody has
  for half an hour. What the person answered within the hour is not brought again because the agent asks it once more in the
  same words, until it has stood so for half an hour.
- **Whom an agent speaks to.** Where only other agents have written to one for two hours or more, the look is told so, by whom
  last, and how long ago the person did: "you" in its words is then one of them, and what their thread leaves open is theirs to
  settle. It is brought only where nobody but the person can give it: money, a login, a code, a thing in their hands, a yes to
  delete what cannot be had again.
- **One that works on for long** is news for the page ten minutes after it wrote something, with no look; the looks at its end
  read all it wrote, after a restart too.
- **Looks are kept over a restart** (`brain/lookBook.ts`), about a message by its time and words. While nobody wrote to its
  agent since, what they made of it holds, and none is taken again: Chief knows in seconds what waits. Those of an earlier
  prompt count until new ones have landed. What they opened, and still waits, is read anew then: where none of three would
  bring it any more it is taken back, so that what was mended in the prompt does not go on asking. Not what a second look
  or Think itself had brought, as no look at its message saw that before either; not what they put off, hear just now or
  have on the agent's screen. A second look may bring again what was taken back.
- **A choice with a deadline.** “In ten minutes I take A unless you say no” gets a look and goes on the page as it arrives,
  even while the agent works. The ten minutes run from the agent’s message. “At 5 pm” means five on that day in the computer’s
  local time. Once the time has passed, Chief leaves the choice closed. The page tells it as settled only if the agent wrote
  or worked after that time. Otherwise it says what the agent promised and that nothing came from it since. The person can
  still be asked when the time is unclear. A time for something else, such as how long a build takes, gives it no deadline.
  Where no look gave the time, code reads it from the agent's own sentence (`timeToAnswer`, `brain/check.ts`): one that says both that it is
  the last moment and that it is for an answer, "I need your pick by 5:30 p.m. today"; of two times nobody knows which. A time of something else ("the run at 13:05 was red", "it needs two hours") is none, "by 5:30" is the next one there is, and another day's is not today's. What the agent does by itself at a time unless they say otherwise is such a sentence too (`deadline`, `brain/still.ts`), also where it said so in the message before and this one only names that time ("Oak is the default at 5:30 pm."). The dots of "p.m." end no sentence.
- **Opening a decision** (`brain/think.ts`, `brain/bring.ts`). Two of the three would bring it: it is the person's, and opens
  within seconds of the agent's stop. The check begins at the first yes, while the second look still thinks, and it opens once
  both are done, or 10 s after the second. One opens at a time, held against all that is open by then. Code opens it in the
  best of the looks' words, held to `brain/check.ts`: the agent's own message, unanswered; no number that is in no message;
  nothing that cannot be said aloud; the screen's own options where a question is open there. No session stands in the way.
- **An agent that waits at its own screen**, for leave to run a command or in another app for anything, is told of by itself once it has waited two minutes, and once: the ten
  minutes behind a talk that Chief began do not hold it, as they hold no new question, but where nobody took up the last one that still waits.
  A yes to that sends nothing and hears where it is: "It is in iTerm."
- **Leave to run a command** is answered on that computer and never through Chief: a yes misheard in a loud room would run what
  nobody read. Its command is neither kept nor said; Listen keeps "It waits for leave to run a command." (`listen/own/states.ts`). Think opens its row by code, with no look and no model's words, and with nothing to choose
  (`isAtKeyboard`): "Shop needs permission to run a command on your MacBook. I can't approve it by voice.", and for several
  "Shop and Docs each need permission to run a command on your MacBook. I can't approve those by voice." The computer is said by the part of its name before a dot where no
  other of theirs has it (`brain/names.ts` yourComputer). It is told once, two minutes after it came, with those of the same
  moment in one sentence for each computer, and never brought again by the hour; a yes to it goes nowhere
  (`cable/chiefSend.ts`). Its row goes as that question leaves the screen, also where the next one stands there within the same
  second, and only a row of its own kind goes with it.
- **How a decision sounds** (`brain/sound.ts`), in five seconds: at most 110 letters and 20 words, who or what, the one thing
  that matters, and a question of eight words at most, one that yes or no answers wherever it can be. One figure in a
  sentence, none of builders' words but those the person used, and in the language they write to that agent in. The rest is in
  its facts, for when they ask. Code holds the looks' words to that; with none that fit it opens in the shortest of the three,
  and one more call says it better within seconds, unless the person has heard it by then. The reasons, `because` for why it
  is theirs and `why` for Chief's own pick, are said by code when they ask: one sentence of 90 letters to "you", in their
  language. `tone` (`curious`, `concerned`, `cheerful`) is given to the voice alone.
- **What it is about** (`brain/about.ts`), for who hears it out of nowhere: "what is that?", "what's the test key for?". Once it is
  open one more call, with time to think, writes two sentences in the person's own world, from what they asked that agent for and
  what it wrote: "It's a key for the tests of your shop alone. The shop has its own." Code holds them to what the messages say
  and to what can be heard: no advice, no name or day that is not there, no "tonight", as they may ask days later. They come the
  moment they ask, with the question behind them; asked once more in the same talk, or
  with none written yet, the model that talks says it.
- **What it is called, and its place in the list** (`brain/list.ts`). `topic`: two to four words, its own among those that
  wait, the same for as long as it waits. `due`: the time that a message names, read by `dueBy` in `brain/when.ts` from when the message was written:
  the next such time there is, of that day, the night behind it or the 12 hours after it, and of the day that stands with it. `decisions.open()` is in the order of the
  list: urgent (an agent stands still on it, and its time is within the next 24 hours or was up to an hour ago), then what an
  agent stands still on, then what its agent works on beside; of each the older first. What was asked half an hour or more before
  a Chief was there to open it comes after the rest of each, the newest of it first, and its row says when it was asked.
- **Chief's own pick** is made once more when a decision is open, with the person's past calls beside the question and by the
  model of their own where there is one ([Learning](#learning)), and written down before they answer. No look ever sees a past
  call.
- **The check** (`brain/unseen.ts`). What no look at one agent can see: the same choice is open for another, or was answered
  in the last ten minutes, or a message settles it that they were not shown. One that they are being asked, or answer now, is waited for.
  What they have just answered for one agent goes to no other by itself: it is asked in one breath, "Shop asks the same: green
  too?", and in its own words where more hangs on it there (`brain/too.ts`). Code finds what could, in the last day's words,
  which it holds in memory; only then is the model asked, in one reasoned call, and once more when that gives no answer. What
  it says is held to the messages, and no answer counts as nothing found. **An agent that waits is never held in silence:** only where the
  person told that very agent is it held back. What they told another one is asked, in one breath where it is one of two things, their words
  there plainly picked one, nothing in what this one writes is new, and it can be taken back, "Bakery asks walnut or lemon again. You chose walnut before. Same?" (`askedAgain`), and else in its own words. What is found after a
  decision opened says it so then, or takes it back, joined or settled, unless the person is hearing it. Of two that open in the same seconds the later one is checked against
  the earlier.
- **Right before it opens** the newest messages are read once more (`theirs` in `brain/think.ts`): a look and its check take up to a minute, and by then they may have answered it
  at another agent, or its agent may have taken it back. What the agent wrote since the looks read it is asked of as for one that is open (`tookBack`), with no model where its words are plain;
  what was said elsewhere since the check began is checked the same way, a "yes, go ahead" together with the question of the agent it was said to. Where nothing was said, nothing is asked. It waits as
  long for this as for the check, and opens then: asked once too often is better than never. **Right before it is said** what was said elsewhere since is held against it too (`elsewhere`). **What they typed to its agent a moment ago**
  is read before Chief speaks of it at all, in 1.4 s and 2 at most (`typedFirst`, `brain/talk/stands.ts`): "Read me Bakery's question." read out one that they had just settled at its keyboard. Each
  time they typed is waited for once, and never for the question that they are answering: that one stays theirs to answer. What Chief told that agent for them is not waited for.
- **Words that are caught up on are read once.** A computer that is heard again brings all that its agents wrote meanwhile: 13 agents that came back had the models asked 5,047 times in two minutes, 4,535
  of them cancelled (2026-12-31). Words older than a minute as they come are held until they stand still for two seconds, 15 at most, and then judged together as live ones are: the agent's last words, and
  up to three questions that nobody wrote to it after (`readOnce` in `brain/think.ts`). What someone answered since is not read.
- **Four agents are read at once at most**, whatever happens (`READ_AT_ONCE`), and the fourth place is kept for one the person waits for: it asks, or they wrote to it in the last two hours. Behind them wait
  those first, then the newest. Of one agent one is read at a time, what it
  asked first before what came later, and the next reads what it wrote meanwhile. A question does not wait for a report: it is read beside it. Only its last words and three more of it wait, those that ask before those that only end a turn; a step says which was
  left out. A computer whose clock is ahead brings old words that do not look old, and this bounds them.
- **Whom a request is put to** (`brain/think.ts` othersAbout, `brain/describe.ts`). A look sees one agent, and took "Harbor, please run it as well" for the person's to do. It is told the names of the
  other agents that run, 40 at most and names alone, behind what is known of its own, and says first to whom the request is put. Where only other agents wrote to it for two hours or more, that stands
  behind its words too: what it asks to be run or checked is theirs, and a choice in what the person gave it stays the person's. `testing/casesFor.ts` holds the scenes, fifteen that ask the person nothing and sixteen that do.
- **Their order is no answer to the last question.** "Book the hall." "300 euros. Shall I book it?": the looks took the order for the answer, and the agent waited for a yes that nobody was asked for
  (2027-01-01). Before money is spent, or something goes out, is published, deleted or called off, what it asks is theirs, unless they answered since or had said that it need not ask: "up to 80 euros, do not ask me again" settles 64, and not 110. A step that can be
  taken back stays its own. `testing/casesShort.ts` holds the sentences.
- **The looks decide, and one call finds the words.** A look says whether a message needs the person, what for, and which ways it leaves open (`prompts/think-look.md`). As soon as the first would bring it,
  one call finds what is said and offered (`prompts/think-words.md`), without thinking first: for each need once, for all looks of that need. It is told the language the person writes to that agent in (the message's own
  where they never wrote to it) and every way found, and is asked once more where one is left out. Where it fails twice the question opens with what the looks found. One card is one matter (`brokenCard` in
  `brain/oneMatter.ts`): it asks one thing, the ways that its question names stand in it, and its suggestion is one of them or none. Else it is written once more, told what
  was wrong, for eight seconds at most, and after that goes without a suggestion. What they decided about something else is left out of what is said (`withoutAnother`). Each look drafted and wrote the words by itself before:
  on ten made-up scenes the middle went from 15.2 to 6.0 seconds (2026-12-31).
- **One question is looked at once.** A look goes on, whatever is said to its agent meanwhile, and that is held against it as it opens (`tookBack`); it is taken anew only where nobody could tell
  what it was, or where it was said in the very moment of opening, three times at most (`lookAnew`). What an agent asks again in the very same words, with no step of its and no other word of theirs between, is not looked at while the first is or stands open (`askedBefore`), and of two
  messages of one moment that ask the same the last is. Written twice within seconds both are looked at, so the messages are compared once more as the second opens (`asksOnceMore` in
  `brain/still.ts`), and one that is the same from end to end within ten seconds, with nothing else said between, has no row of its own. One that leaves a sentence out has: that sentence may be what waits. A typed "yes" after such a repeat is the answer of the row that waits. Where one agent asked another to put it to them, by a message that names it, and the check says it is the same, it stands at the one that puts it to
  them, and the other hears by that one (`passedOn`).
- **Two agents, one question** (`brain/too.ts` isOne, `brain/bring.ts` join). Asked once only where both agents wrote the
  very same, with one question in it, all that the looks made of it stands in that, and what was said from the person's last
  word up to it is the very same too: "Shall I put it there?" is of one thing here and of another there. No list of the words
  that turn a question into another is ever whole. Never for what cannot be taken back (`brain/lasting.ts`), or for a question
  on a screen. Both are named, always: "Shop and Docs ask the same. The demo needs a currency. Dollars, or euros?" With no
  room for that, or in any doubt, each is asked by itself. Right before a yes is sent, after the other computers were asked,
  both are looked at once more: was anything written to one or by it since, it goes to neither, they are told, and each is
  asked anew (`brain/decisions.ts` moved, parted). Each has its own receipt: what did not get it is named, and "again" goes to
  that one alone. What Think opens between two agents names both too, and is never of what cannot be taken back.
- **The same ways in words of their own** (`brain/too.ts` sameWays, askedWith, `brain/think.ts` askNear). "Is it 9 or 12?" here and "I found 9 in the plan and 12 on the old site. Which is right?" there stay two
  questions: neither code nor a model can be trusted to tell a bowl's price from a cup's (2 of 3 plays took them for one, 2026-12-31). Where the check has both messages whole and says that nothing sets them apart, and
  code finds each way of the one in the other, the second is asked with the answer to the first, by its own agent and matter: "Billing, the subscription price: 9 too?" All that a yes sends is said, but for whose word it is by, and ten minutes later it is asked in its own words again. A yes sends that way to that agent alone,
  and anything else sends nothing. Written after one pattern ("the kitchen wall", "the hall wall"), or not to be taken back, or without a name for its matter, it is asked in its own words.
- **A question stays open until it is answered or moot** (`brain/waits.ts`, `brain/still.ts`), whatever else is said to its
  agent and whether that works on. Words to the agent, the person's or another agent's, close nothing by themselves. What can
  mean nothing else does, with no model: one of the options, a yes or no to it, the agent saying that it took one of its own
  options or needs no answer, the person telling an agent that all from before is closed (`closesAll`, `closedBy`), which ends whatever that agent had asked
  until then and nothing that it asks later. Only a message that is that and nothing else does so, or goes on with "New one: ...": with any other sentence beside it ("The lamp can wait."), or as the answer to what the agent itself offered, the model tells.
  So it does where they drop one matter in their own words, and "never mind" is for what the agent asked last, also where that was never brought. A bare yes at the keyboard is for what the agent asked last, and its older question waits on.
  An answer that Chief gave names its question, and is none to another of that agent's, whatever the model says; only where they
  said that it is for both, or speak of what the other asks, does the model tell. "What else?" with that one closed as it is looked at: that is said.
  An order that Chief sent settles none. The checks know such a message by its number, so the same words typed later can still answer a question.
  The rest is asked of the model in one call, 25 messages at a time and none left out, and no answer from it means that it
  stays. What was read and answers nothing is marked (`still`), so it is asked once. Right before Chief says a decision, this
  is asked once more when anything was written since, beside the talk that all else gives way to.
- **Behind.** Think knows how many agents stopped and are not looked at yet, and since when no look gets an answer. "Nothing
  needs you" is said only when none is behind. At a start those that ask are looked at first, then those the person wrote to
  last.
- **Think.** A Claude Code session on Qwen4, which reasons too, and a conversation of its own each round: it is told the page, the
  rules, what is open, the last each agent wrote within two hours, and the news. A line it leaves out of a project is named to
  it once a round; what a round that was cut off had taken off is told to the next. A line of more than 240 letters is
  not written and comes back alone: the others are, and what stood in its place stays until it is given shorter. All that happened reaches it as news, at most every 30 s: also
  what opened, and what one look of three would have brought. It keeps one page, closes what was settled, writes down what
  came of a decision, and opens one itself only for what lies between two agents that both write of it, neither having started
  the other: code refuses all else. An agent that nobody answered for half an hour is looked at once more: then all three must
  agree. The page says first how that stands which the person asked for themselves: beside an agent's news is what they asked it
  in the last day, twelve things at most. Without it the page told of test counts, and lost the one thing they had waited for
  within the hour. For each conversation the page marks how far Think read. A message left out for lack of room keeps that
  mark behind it, even if later words fit. Think starts at the first such gap in the next round, including after a restart.
  If nothing else happens, it starts a round within ten minutes of the one that left the gap. When an agent closes, Think
  reads what remains in its last window before letting it go. A correction like “Friday, not Wednesday” can still reach it
  after “thanks”. A message counts as read even when Think rightly adds nothing. After each round the page carries these marks, in
  the same write as its words (`page.json`): of each agent the newest message Think was shown, never past a gap; and of each
  project the agents it is of. A page without them, from a computer of an older version, has taken in nothing.
  It also carries, for each computer, up to when what the person said to Chief there was taken in: the time of the round, or
  just before the first line of that computer's talk Think was not told yet. What they told Chief or decided after it, on any
  computer, is not on the page: a question that the page would answer goes to the model, with the talk beside the page.
- **Ideas** (`brain/ideas.ts`). Where nobody asked anything, the third mind thinks for itself: what is new and worth beginning (for those
  who use the product, for the person's own day, or as two things that are worth more together), and what has slipped through (they asked
  for it and never heard what came of it; it is broken and in nobody's hands; the same trouble for the third time; two agents at the same
  work). It does so once a day: the first time they are about after five in the morning, on the clock of the computer that thinks, with a Pro plugged in
  at any of their computers, asleep or awake (each round is paid for, and without one there is nobody to tell it to),
  and not in the first five minutes after a start nor before Chief has read what was written meanwhile: it would know little. Where there is too little to think over it is no
  round, and counts for none. It does so in a Claude Code that is there for that round alone. It is given the notes: what
  the person wrote themselves in two days, the page, their rules, one line for each agent, what waits, what they decided, and what it
  proposed before with what they said: about 10,000 tokens. It is asked in two steps. First it writes down ten, freely, with no tool; then
  it makes sure of the best, with `search` and `read_agent` and 14 looks at most, and writes down up to four. The tools hold it to that:
  asked for both at once it looked up 45 things that were mended long ago, and thought of nothing new. One that cannot be brought as it is (a word nobody could say,
  a figure that nothing says, a part of the order that they would not hear) is given back to it once.
  Each is then held against what was written of it in three days (what it quotes and what came right after, the likest, the newest of
  these, what its own agent wrote), three times, by Qwen4, which costs nothing: one voice that it is not so, that somebody has it in hand,
  or that its agent would be asked for more than the person hears, and it is dropped. What was dropped is told to the next round, and does not come again.
  The best is opened as a decision of kind `idea`, with the `order` that its agent gets on a yes. One waits at a time, behind all that an
  agent waits for, and never urgent. One a day comes by itself: that is the most, and no quota. Where a round finds nothing worth bringing nobody hears of
  it, and the others that are ready wait for the next day, or for them to ask. What an agent waits for never waits for this: that is Think's, at once.
  "Any ideas?" brings the next one at once where one is ready, and has it think where none is: at once, or as soon as a quarter of
  an hour has gone by since the last round, half an hour where that had no answer. A round they asked for is not the day's, nor is what it
  brings (`brought` `asked`). While one waits, or is ready, it is
  held against what was written since each half hour, and closed once somebody took it up. After a day it is over.
  A round is paid for: its time is kept before it begins, and what it wrote down before any of that is held. So one that a restart cuts
  off is not begun again before the next day, or where they had asked for it a quarter of an hour after it began, and what it had written
  down is held before that.
- **Talk.** Code answers what needs no model, at once: an option, a yes or no, their own words for the open question ("only for
  the US"), a row or a topic, picking and putting off (`brain/picking.ts`, `brain/when.ts`), whether an order was done
  (`brain/plain.ts`), "why" and "what would you do" from what Think wrote down (a reason they have
  heard is never said twice: what is behind it the model finds), who waits for them when they ask who is stuck, what they decided
  last, "did you send it", "louder" (not "it'll speak up": that is somebody else), a goodbye. The rest goes to a second Claude Code session, which does not reason,
  as the person waits for it: what they said, with what is new since it last heard of the page, the open decisions, what they
  decided and what came of it, who is stuck, and one line per agent, about 5,000 tokens at most. It answers in one or two
  sentences, in the language they just spoke, and only what it marks to be heard is spoken. With an answer or an order that no
  tool was called for, only a question of its is said; and what an agent "will do" is never said unless something was sent to
  it in that turn. How work stands is told as to its owner: what they can use or see now, what comes next, what is stuck. Where an agent was named in
  the order and the model only told how things are, or wrote nothing, they hear that it did not go, and are asked for it: "Nothing went to Shop yet. Should I tell Shop to open the safe?" "Hỏi Shop
  mở két thế nào." is such an order too, though it has a question's form (`asksNamed`); "Hỏi Shop chưa?" asks Chief. So is "Shop, close the window.", and "The window is open." says
  no more of it than any other remark. Only "Shop already closed the window." answers it. An order to ask is done with where the very
  thing that they wanted to know was just said and is so: "Ask Shop how many pages there are." "Shop says there are nine pages." One small question to the model tells that from "Shop is on
  page two." (`brain/tellsIt.ts`); not surely so, and it is asked for. An order to do something, or to ask again, is never done with so, nor is one with more behind it ("… and tell it to print them."). The judge is asked in place of asking the
  model again, so that they wait for one of them only. "Ask Docs when the show starts." goes at once also where a judge finds nothing decided in it,
  or cannot say (`ordersToAsk`); "Maybe ask Docs …" does not. Asked then what it just told Shop, Chief says that it did not go.
- **A conversation begun anew** keeps what they told Chief (`brain/toldChief.ts`, `theirWords`). It is given the last six
  exchanges, and once, before them, what they told Chief earlier today, and always in the last four hours, in their own words, the oldest first: a limit, a name, a
  choice, a yes or a no with the question it was to, "I'll check it myself". Not what they asked, took back ("Scratch that.",
  "Thôi bỏ đi.") or may not have said, nor an agent's words. Code picks them, from the talk held here at once and from the whole
  day's talk file once that is read, so no turn waits for it; 24 at most, 200 letters each, and the newer word counts.
- **"How is everything going?"** (`brain/going.ts`) is what they ask first, and code answers it from the page and the
  decisions that are open: how many wait, then up to three projects, one sentence each, then what the others are at: "Two more
  are stuck, the rest is quiet." The one with most at stake first: something due today or in two days, something stuck,
  something that waits for them. Under twelve seconds, by letters; where that is short each project gets its main part alone,
  never less than what is stuck or the day. What they were told in the last hour is not told again: "This is new since we last
  spoke.", or that nothing is; and to "what did I miss?" it is what moved since they last talked: "This is new since last
  night." News of an hour or more says how old it is. After it "and the shop?" gets all that is said of the shop aloud, and how
  much waits for them there. "Is anything broken?" gets the projects in which something is stuck or failed, what is stuck now
  first, three at most, or that Chief knows of nothing. Where the page has no words in their language, or they ask more than that,
  the model answers. Code answers from the page only where nothing of what they ask about is newer than the page
  (`brain/fresh.ts`): no agent of it, or of all where they ask of all, wrote, or was written to by them, past the page's mark,
  and the agents of the project they name are known. Otherwise the model answers, with the page and what came after it: of
  eight agents at most, those that failed or ask first, the newest three messages each, as a model of others is given them
  (outward.ts), and the newer counts where they differ; the rest are named as not looked at yet, and it says it has not looked
  at them, never that nothing is wrong. That all is well is not told from the page alone either (`fresh.ts` unknownStates): to
  "is anything broken?" where an agent has failed by now and its project's lines tell no failure, and to "how is everything?"
  also where one asks while its lines tell nothing that waits and no question of it is open, the model answers, with the
  states; an agent of no project the page knows of is told by no line. Where nothing says otherwise the page's answer stands. The page lags Think by a round,
  and Think writes nothing while they talk: of 36 questions asked 5 s, a minute and five minutes after an agent failed or mended,
  19 were answered wrong from the page, and none so (`testing/freshReplay.spec.ts`, 30 Dec). Of three talks in which an agent
  mended or failed a minute after the page, code had none right in three runs, the model all, its first word after 0.5 to 0.9 s
  (talkScore, 30 Dec): no sentence by code goes before it. A computer it does not hear from is named: what is there is as it
  last was. Asked about that computer by name, Chief says it cannot reach it now.
- **"Where was I?"** (`brain/whereWas.ts`), after Chief broke in. The talk line it begins with by itself keeps where their own last
  words to agents were, never the words: the newest within 8 hours, and a second agent's written to within 10 minutes of it. What
  Chief sent for them is not theirs; where it broke in twice with nothing of theirs between, the first time counts. Code answers,
  with no model, in one breath, naming its source, their last message, never what they were doing: "Before I interrupted at
  12:05, your last message was to Shop. "…"", how that agent stands now, "Before that, you wrote to Docs.", and "My earlier
  question still needs an answer." Their words are masked, with no code, and get what the rest of the breath leaves (120 letters
  at most). Of an agent at rest nobody knows from its state that it is done: "Shop has a question for you." where one is open,
  "Shop has finished." only where its own last word says so, else it has stopped for now. In Vietnamese with no pronoun: "Lúc
  Chief ngắt lời là 12 giờ 5 phút." Their words are theirs only while Listen still has them as theirs. Past 30 minutes it says how
  long before it was. What it doesn't know it says: "I can only go by your messages to agents.", words that are gone, and "I
  can't reach Mac 2 right now." as the last sentence; "I haven't interrupted you here in the last eight hours" only of the
  computers it hears from. Times are the computer's own, "noon" at twelve. Only what they write is known, not what they type
  or have in front of them.
- **What is said of a project aloud** (`brain/passing.ts`). The page's lines are in the agents' words, which the person has never
  read: "row 6 red, bar 1". So above them stands the one thing that matters most to them now, in ten words or so, and up to two
  sentences more for when they ask for this one. They begin with `>` and `>>`, in English, and in Vietnamese once they speak that with
  Chief. The model writes them when the lines change, last of all in the line and beside Think's session: three versions at once and
  with no thinking, as one that might think counted its words and argued with itself until its time was up, one time in four. Code
  refuses what is too long, has an id, a version or a builder's word in it, names a number or a day that the lines do not, or tells of
  what waits for them, which is told apart. Of each sentence that is left the model says in one word, with how sure it is of that,
  whether the lines bear it out (`prompts/think-borne.md`); "it is fixed on Thursday" is judged with the sentence it leans on, and goes
  with that. The version whose first sentence is the surest is said, with what stands of
  the rest; none of them: once more, and then code says the line that matters most. It is given what it said last, and uses those words
  again for what is still so: each sentence has its own time, and the same words are no news. The model that talks reads them beside the
  lines. Code holds to four things whatever was written. What is broken now is always said: where none of the sentences tells of it,
  code does after the first, among other projects too. What a sentence hangs on ("if the test passes") is never cut off. One that names a
  day or a time that has passed is over, and lines that are written again on another day are asked for anew. And with more said than the
  page has room for, the projects that moved longest ago lose it first, so that Think can always write.
  In two languages a sentence is one: each is held to the other by the same one word, and where one of them falls, or only one
  language has it, both do. Where nothing came of both twice, the language they speak is said alone.
- **What the person tells Chief** (`brain/toldChief.ts`). Once a talk is over (its end, two minutes with nothing new, or found as
  Chief begins), Think reads what they said in it, from this computer's own lines of `talk.jsonl` by a mark: a restart loses nothing
  and tells nothing twice, and two computers never tell one line. Only what Chief took as theirs: what was the room's, and words it
  asked back about, are left out, and of a line that sent something only the rest is news. A round comes for it within a minute. It is
  for the page, with when it was said; the newer word counts, and where an agent writes otherwise after it the page has both. It makes
  no rule and goes to no agent. Where what they say goes against what an agent does now, Chief asks once whether to tell it; a sentence
  of the model's that says it will tell an agent, with nothing sent, is that question by the agent's name (`talk/byModel.ts`).
- **A line that is over** (`brain/holds.ts`). Think leaves a line on the page beside the very message that ended it, and Chief says it as
  how things stand: of an evening's 23 lines eight were over. So each line is held against what the agents of its project and the
  person said after it, every five minutes at most and each message once. Three quick answers name the message that ends it
  (`prompts/think-nears.md`); they miss little and take much for an end that is none, so three more, with some thought and that message
  alone, must all say so (`prompts/think-ends.md`). Think is told of it at its next turn, which begins for that alone too, with the
  message beside the line, and writes the project again: it has the last word. A line that names a decision which still waits for them
  is left as it is.
- **A second reader of every answer** (`brain/reads.ts`). One word of the model that holds the talk, two seconds at most, says which way they chose, or
  that they want something of their own, want time, call it over, or said nothing to it at all. An answer goes to an agent only where
  that and code, or that and the model that talks, take their words the same; else Chief says back what it would send, and their yes
  sends it, or the same words again: of an answer to what Chief itself has just asked no reader is asked, or it would come back for
  ever. A plain yes or no and the option's own words wait for nobody. How often it reads as a person would:
  `brain/testing/readsScore.ts`.
- **A yes costs one question more at most.** Where their yes to a short question would only get the whole of it read back, the whole
  is asked at once ("Should I ask Docs to publish the price page tonight?", and not "Put it up?" before it): `whole` in
  `brain/deliver.ts` says which those are. Of an idea of Chief's own that is its whole order, as soon as the second reader takes their
  words for the yes. Who asks what that was ("What did you just ask me?", "Say that again?", "Tell who?", `asksWhatAsked`) hears it once more, whatever the reader of answers takes it for,
  whole, by code, and it stands: the yes behind it sends it. Where Chief itself has asked something ("Shall I tell Docs: ...?", "Both, ...?", "Which one, ...?") and code
  does not know their answer, the second reader reads it against just that question, before the model that talks (`talk/standing.ts`): a yes
  has the same question put once more, unchanged, or with whom they mean; a no or "later" is a no; something of their own is asked for
  whole. None of these sends anything. Where the model speaks as if something were done and nothing went, the option that the second
  reader hears is asked back. "Shall I tell Shop to add the cake?" in the model's own words is such a question too: a plain yes sends
  what it says, where it names one agent and what to do. A part of what was read back, said as a yes ("right, just those two"), has it
  asked once more too. A bare yes to "Could you say the whole message again?" or "What
  should I say instead?" is to nothing. A plain no to what was read back ends there: "I won't send that to Shop." Only who wants something else is
  asked what.
- **What ends their sentence counts** (`takenBack` in `brain/heard.ts`). "Sure, delete them. Actually, keep them.", "Ừ, gửi đi. À thôi, đừng
  gửi." turn the yes round, and nothing goes: it is never read back as a limit. "Actually, keep the ones from May" is a limit, and "open the
  other one" another order. "Yes, the May ones only." and "Ừ, không phải ảnh xanh, chỉ ảnh đỏ thôi." stand in what is
  asked back. Another act in place of the one read back ("Yes, actually only archive them.", to deleting) sends neither: what to say
  instead is asked (`otherAct` in `brain/second.ts`). Where they change a part of it, only the order
  they have now is asked back and goes (`brain/withChange.ts`): "Send the invitation to forty customers", "Send the invoice to Mina, not Maya".
  The old one never stands beside it, and where their words alone give no clear order the whole is asked for. Their yes stands in no order,
  whichever word it is ("Đúng rồi, gửi cho mười ba khách nhé.", `yesFirst`). Another thing with their
  yes, to what cannot be taken back ("Yes, the videos.", to "delete the photos"), has the two named: "The photos, or the videos?", "Ảnh hay
  video?". Only the answer goes, read back whole, and a yes to the two is none to either (`brain/otherThing.ts`). "The whole lot" and "cả lũ"
  are no other thing. A limit stands beside it as before. One of
  the ways they were asked about is the answer, whatever it sounds like ("wait with it", `isOneAsked`). Words that break off ("So the one from last…") are asked for whole once, and then let be; a yes behind them
  is to nothing (`talk/standing.ts`).
- **An offer is what the model hands over** (`brain/offerMark.ts`), and no sentence that code guesses at. Behind its words it writes a mark with one agent's name and
  what that agent is to read. The mark has the code of this talk: another in each talk, given at the very end of a request, kept in no log, step or stored talk.
  Marks in what an agent, a page or a file has are taken out before the model reads it, and what it writes of one is never said or shown, cut off or in pieces.
- **Code asks it**, always with the name and with all that goes: "Should I tell Shop to delete the old branch?", "Should I ask Docs, ‘when is it ready’?", "Bảo Shop xoá
  nhánh cũ nhé?". What was asked is kept as it is asked, the agent by its id, one at a time. A yes or a "do that" sends just that; with nothing kept a yes sends
  nothing. What cannot be taken back is read back, and one plain yes to that is enough, whoever thought of it: where the question was the
  last thing that Chief said, named the agent, the act and the very thing (`saysAllOfIt`), a payment with its sum, where just that goes, word for word, and where the yes is in their own voice
  (`isOwnVoice`: not from far, not in doubt, nobody else spoke in between). Without any one of these it is asked once more. It is over once something else is asked, or the talk is; where that
  agent has got other words since, it is asked anew. An agent that is gone gets nothing, and neither does another of its name.
- **A mark that is not whole**, comes twice, or names no agent or two is no offer: "Who should I tell, and what should I say?" What the model asks in words alone
  ("Shall I tell Shop to ...?") is not said, and nothing is kept of it: "What should I tell Shop?" Only "Shall I pass that on to Docs?" (`passesOn` in
  `brain/speech.ts`) is asked with what the person had said last, at most two minutes before and not sent yet: "Should I tell Docs, ‘the back page looks too pale’?"
- **What an agent asks is told with its name**, by code (`brain/ownOffer.ts`): "Docs asks, ‘shall I tell Shop to delete the old branch’?" A yes to it is the answer to
  that agent alone, read back first: "Tell Docs yes: tell Shop to delete the old branch?"
- **One question at a time for an agent** (`heeding` in `brain/deliver.ts`). Once an answer or an order was put to them instead of sent, nothing more goes to that agent
  in the same turn, by whichever tool and in whatever words, until they answer. Another agent gets its own order all the same, and what was refused without
  asking them may be said right and goes.
- **A limit of theirs is never lost on the way** (`forgets` in `brain/second.ts`). "Up with it, but hide the discount line." "So up it goes, with the
  discount line hidden?" "Yes.": the option says nothing of that line, so nothing goes yet, and what is read back holds their own words for it.
  The same for a number, a day, a shade, an order of theirs and an idea of Chief's, whoever worded the question.
- **What was read back is what the yes sends** (`isAsked` in `brain/deliver.ts`). It is known by whom it is for, what it was asked for and what goes: a plain yes
  right behind it sends just that, once, and no word of it is weighed again. The newest one read back takes the older one's place, and another question, a no or an agent
  that is gone ends it.
- **An order of its own is no answer to what waits for their yes** (`brain/newOrder.ts`): "Tell Garden twenty menus, not twelve.", to "Shall I tell Garden: wash nine towels?", names an agent and speaks of something else. No reader weighs it.
  It goes by itself, as any order does, to the same agent or another, and the other is asked again right behind it, once: "Told Garden: twenty menus, not twelve. Shall I tell Garden: wash nine towels?" Where the new one has to be asked too, that
  comes first, and the older one with their answer to it. "Tell Garden to go ahead." and "Tell Garden eight towels, not nine." are of what was asked; with "No," or "Actually," before it the older one is off.
  Who names only another agent ("Tell Bakery instead.", "No, Bakery.", "Let Bakery do it.") has that one get what was open, and the first is off (`onlyOther` in `brain/other.ts`): at once behind "instead", "not Garden" and "No, Bakery should do it.", else, and where the two names sound alike, it is asked first. With "too" both are asked about in one. A limit told to the one that is to delete ("Tell Garden to skip the invoices.") is of that delete: both are read back as one, and nothing of it is asked again.
  What was open goes by a yes alone, and to whom it was for: where the model writes it into the message beside the new order, it is taken out. What went or is read back with it in it is not asked once more.
- **Who is offered to hear something, and asks for just that, hears it** (`wantsOffered` in `brain/readOut.ts`): "What's going on with Shop?", "Tell me about the bread bags.", and "Go with the second one.", which chooses between what they have not heard yet. It is read out at once, and the offer is not made again.
- **A change to what was read back is read back in its place** (`amends` in `brain/deliver.ts`): "Make it three tins, not four.", also with a "No," before it. "Make it so." is a yes. One thing more is a change too: "Add a wide brush to that." has both read back in one. "No, keep them after all.", to "should I ask Docs to delete them?", is the other option, and goes.
- **A no that says what they want instead is a yes to that** (`brain/instead.ts`): "No, 60.", straight to "Pay the bill of 80 euros?", has 60 paid, and is as weighty as the bill is: it is read back with the
  question and goes with their yes, as "60, not 80." does, whether the model takes it as their words, as the no or as an order. Whatever stands behind the no counts ("No, store credit.", "No, exchange it.") but a reason, a refusal or what comes before it: "No.", "No, too early.", "No, ask Dana first." and "No, keep them." are a no and go at
  once, and a no with its reason goes in their words, whatever the model takes it for ("No, I still need them.", `refuses`); it is never asked back as the yes. "No, let me think." and "No, wait." are a no for now: it stays open, and nothing is sent or asked. A name in the reason changes nothing ("No, Harbor is using them.", `tellsOfAnother` in `brain/other.ts`); only "No, Harbor." and "No, ask Harbor." are of that agent. "No, 60." goes at once too, to what can be taken back ("Print 80 copies?").
- **What the model asks back of an answer is what the yes sends** (`askOwn` in `brain/talk/asksBack.ts`): "Save the draft every five minutes instead?" "Yes." sends
  that sentence. A limit they said beside their yes stands in it, else their own words are said back; a question no yes answers ("Which months?") keeps nothing for
  one. What cannot be taken back is read back whole after it, as ever.
- **Who thinks aloud is left to think.** A whole question with nothing behind it ("And how?") is no thinking aloud, whatever the reader of pauses makes of it: it is answered. "The attic. Who even goes up there.", to "Keep the plan for the attic?", is no answer yet: where the second reader takes it for none,
  what the model would make of it is a guess, and is not asked. Chief listens on, and the question stands (`brain/talk/byModel.ts`).
- **A no in front of their words is never taken for a yes**: "Không dùng dữ liệu mẫu." to "Cho dùng nhé?" is not to use it.
- **Words for somebody in the room are no limit** (`besideYes` in `brain/room.ts`). "Yes, the coffee is in the kitchen.", to an order read back: the
  same question comes once more, without them. Only where the words themselves tell of the room; "Yes, the bus is here." does not.
- **What goes is what the question said**, to a crowd too, and not what they had said around it. Whom an order is for is said once, though
  their words say it as well (`partOf` in `brain/speech.ts`). One to remember it (`remindedOf`), "Remember to ask
  Shop for the bill.", asks Shop just that, and never to ask itself. "Đừng kèm" is in "mà không kèm": what they held back is asked for once.
- **What wants nothing sent is no order that did not go** (`leavesAsIs`). "Nothing. Let's leave it there.", "No thanks. I'll read the draft
  before I decide." get "Noted.", and a question of an agent waits on. So does "No." to Chief's own "Which one did you mean?": code ends it there,
  no model reads it, and nobody is asked to say their "No." again. A no to what was read back hears "Nothing sent.". "Cancel it" in an offer of Chief's own goes at their yes only to the agent
  that knows what "it" is: the one that waits for an answer, or that has just got something of theirs. "Yes, ask Numbers." is a yes to
  "Shall I ask Numbers?". What is asked with "that" or "it" ("Who changed that deadline?") is asked of nobody but the agents just spoken of, and no other is offered (`isBesideIt`, `brain/talk/asksBack.ts`).
- **"I settled that already"** (`brain/letgo.ts`) closes a question at once, and its agent is told that it is settled, where "we do not
  need that" tells it that it is not needed. Where the question looks like one they did settle, it is named by what is
  different: "The shop needs a second key, for its tests. Get it?" What they settled is told only where it changes this one ("A new key stops the first one. Make it anyway?"), and a choice of two stays a choice: "Heron, or gull?", never "Heron on it?" (`brain/unlike.ts`).
  **A card is one matter** (`brain/oneMatter.ts`): where a look made its options of two ("Teal, heron", "Teal, gull", …), those of the one its agent asks about stay, so that no yes answers another. A bundle that the agent offers as one ("red with white, or green with blue?") stays whole. That others did something ("they opened
  the beta") closes nothing, nor does "nobody did it"; "she told him yesterday" may be of anything, so the second reader is asked.
- **One question and one agent at a time**: a question that they ask for is read once, in its own words and with no advice; what another
  agent asks comes with that agent first ("Garden asks: …"). What was just sent is told by its words, also where the agent's name was heard
  wrong. What has no copy it never advises to delete: it would keep it, and says that this is why. What an agent has said ("Site said the
  total is wrong") is noted, and is no word for it that did not go.
- **The clock of a turn** runs from their last word, and a slow model is never stopped for being slow: asked again it stands at
  the end of the same line. Nothing said by the fourth second: a few words by code ("I'm checking that for you."), as the first piece of the
  answer's clip, so no microphone opens in between, and only where the words were surely for Chief. An agent takes about three
  seconds to take their word: a send that is not over in a quarter of one is told by "I'm passing that on." at once, and by what came of it, in one clip.
  While orders go no clip is open for longer than six seconds with nothing to say (`staysOpen` in `brain/talk/says.ts`): it ends with those that are through, the microphone opens, and what comes
  of the rest is said in a clip of its own: 1.5 s after the microphone opened at the soonest, and where they have begun by then behind what they say (`untilTheyAreThrough`), with the next answer. It does not open while an order has gone for less than 4 s, which holds it back once. An order that has not gone by then goes with what they say next, and also where they say nothing. Where that takes it back, or the order leans on one that went ("hang it up", a limit behind both), it goes to nobody and they hear "The rest isn't done yet."; one that went and did not get there
  is asked about. Nothing else is said in between, however long it takes: one order had been told three times. By the tenth, what code
  knows of the agent they ask about, or, where the model has looked, that nobody has said it and whom it could ask. No look after the eighth, and two at most
  (`read_agent`, `search`): asked for the token limit it once searched 45 times and never answered. What it tries to
  send and is refused four times is over as well: the model is stopped at its next tool, and asks them. At the twenty-fifth second it is
  over: "I can't find that. Which one do you mean?" where it had looked, "I can't think right now." for a model that had
  not, whatever it had begun to write. An order still on its way then is told of once it is there.
- **What has not gone is called off by code** (`brain/callsOff.ts`), never by what a model makes of the words: "Cancel the Garden one.", "Actually, not Garden.", "Khoan, đừng gửi cho Garden." stop that order at once ("Not
  sent to Garden."), nothing more goes to that agent in the turn whatever the model calls (`Turn.notTo`), and the others go on. "Forget it." with two that wait stops both, and they are asked: "Site and Garden have not got it
  yet. Which one should still go?" So it is after a tap. A new order, a limit or a correction calls off nothing ("Skip the intro.", "Don't tell Garden before six.", "Never mind the roses, do the tulips."): it is heard with
  what they said before it. Where another Pro takes the talk, or its cable goes, before an order went, they are asked as they talk again: "Garden has not got it yet. Send it?" Where that agent has had another order since,
  they hear which one it was. A yes has their own words heard anew, and judged as any order is; a word of them that was doubted is doubted still.
  Something else in the same breath ("Forget it. How is Site?") is answered first, and which one should still go is asked behind it.
  Where that is not said (they went on, they want quiet, or something else had to be asked) they are asked once that talk is over. What they called off never comes back with what they say next.
- **What went is taken back by code as well**, where they say so in plain words right behind it, in the same recording or in one of its own: "Actually, no need.", "don't bother", "thôi khỏi" (`needless` in `brain/change.ts`).
  Its agent is told to stop. Not where it says why or how: "Remove the old banner. It's not needed any more.", "print it, and leave it there", "chạy test mà thôi". Nor by code where somebody else has just asked them something: "No need." is most likely to that one.
  "No, leave it." may mean the thing itself, so in a recording of its own Chief asks: "Stop Site?" (`mayLeave`). Other words in the same recording go to the second reader (`brain/behindIt.ts`); where it gives no answer in time nothing is added to the order, and they are asked. "But not in Europe" goes on from it, and needs no reader.
- **Who only wants to know something is answered with no tool to choose** (`brain/door.ts`). With tools in its request this model writes what it
  thinks before its answer, in 29 of 45, and its first whole sentence was there after four to six seconds; with none it began with the
  answer in all 45, whole after 0.9 s. Claude Code has no word for that, so what Talk asks of the model goes through a door on 127.0.0.1
  that sets `tool_choice` to none for such a turn and changes nothing else: one conversation, with one history. Each door takes
  one key alone, made as Chief starts, which only the Claude Code of that mind has, in its environment; whoever comes without it is
  refused before anything is read or asked.
  Such a turn can send nothing, so its first sentence is said at once also with a decision before them, and it is begun before all else is known (below). Where it says that nobody has told
  it that, they hear "Let me look that up." and it is asked again, with its tools. An answer, an order and a wish ("can you ask Docs for the
  plan?") have their tools from the start, and so has what may be their answer to the decision before them: "What if we wait until Monday?"
  And so has whatever stands beside a question: "How many pages are there? Yes, print it.", also where no mark stands between the
  two: "is it tested open it" (`brain/behind.ts`). It is a question alone only where each part of it asks, or wants nothing itself ("Hey Chief", "by the way"). "Why not tonight?" asks
  what there is against it and is sent to nobody, while "why not" by itself is a yes. A tool that the model calls all the same is refused. So is an answer
  that says something was sent or done ("Sent. Site opens it now."): nothing of it is said, it is asked for once more, and after that they
  hear "I have no answer to that."
- **What was written of what they ask** (`brain/beside.ts`, `listen/search.ts`) stands beside their question before the model begins, as
  the page has six lines for a project and an agent one: six messages at most, of the last seven days, between them and the agents they
  write to themselves, or only their own words where they ask what they said. The closest come first: those with most of their words, a
  rare one for more than a common one; a new one before an old one; words that stand near to one another; an answer before what was told
  in passing, however much of that has come since. Before all of them, of "my printer", come three where an agent writes "your printer".
  Of a long one stand its beginning, which says what it came to, and the place where their words are. None to small talk, and to how a project stands that the page has. Where they only ask on
  ("Why?", "And how?", "is it done yet?") it is of what Chief has just said: the words of its last sentence are looked for. Asked why, what was written for it or against it is the answer, also where nobody called it the reason; asked how, what was done for it, and not how it stands now.
  Where the model says that none of it tells what they ask, code looks once more while they hear that it takes a moment: at any day, and in the twelve newest messages of the
  agents that they or Chief just spoke of, two at most. The model answers from what is new in that, 4,000 letters of it at most, and may look itself with other words. Not where they only asked on in
  English, as the words are known there: with nothing new its first answer is said at once. A look of its own is a call to it more, and all of it took 1.6 to 5.4 s in four of four, of which the
  look was 0.1 s (2026-12-31). Of days that are over (`look_back`) it always looks itself.
  `search` gives both sessions the same, and says where no message has every word.
- **Without a model** (`brain/reach.ts`, `brain/talk/self.ts`). The first refusal of our key (401, 403), of whatever call, is known
  to all of Chief: no look begins, Think waits, and nothing is asked for the person. Claude Code tells of one 2.3 s after the
  ask, so whoever asked just then hears "I can't think right now. I'll tell you once I'm back.", and the talk is over. Once they
  heard it the devices are told (`chiefModel`), and the Pro shows no Chief. One word is asked of the model after 5, 10 and 20 s,
  then every 30 s, and at each touch. When all is there again Chief says so by itself, by the rules of every talk it begins:
  "I'm back. You asked about the shop: …" with the answer, else "I'm back. Two things wait, the van colour first."; and nothing
  where it was away for less than a minute and nobody had touched it. A model that is only slow is not out.
  A day that is used up (`usedUp.ts`: 429, with a `retry-after` of ten minutes or more) says until when. They hear that at once, in one
  sentence with the hour, and of an order in the same breath that it is not sent. Nothing is asked before that hour but one plain
  word at a touch, once a minute at most: an allowance may be raised meanwhile, and Chief is back at once. That word has room for a whole turn, as
  the server refuses only what is more than is left of the day; for the same reason a small answer in between does not end it.
  A 429 is also read for what it says (`limitIn`): of a day with no wait named, which is then over at midnight UTC, and of a credit that is gone (402 too), which is as a key that is
  refused. One of a minute is asked again, but for the talk only where the wait it names is 5 s or less, and for the looks 30 s: else they hear at once "I can't think right now.
  Ask me again in a minute.", and of an order that it is not sent. Again within five minutes that is "I still can't think." and "That is not sent either." The log has the kind and the
  wait, and nothing of the server's words, which may name whose key it is.
- **Without anybody who listens** (`notHeard` in `cli/src/cable/chiefPro.ts`). Their day of listening may be used up, which the backend says with the hour at which it is new, or the transcriber
  is out of reach or fails. They hear why, in one sentence behind what is being said, and the talk is over: "I've used up my listening time for today. I can hear you again at 7 in the morning." or "I can't hear
  you right now. Try again in a minute." Until that hour no microphone opens behind anything, each touch is told so at once, and opens a stream beside it: once one listens again the next touch is a
  talk. What Chief has for them it says all the same. On 2026-12-31 it had been still, the microphone had opened again, and the talk was over 15 s later. A noise that was not made out is
  still nobody's.
- <a id="its-own-program"></a>**Its own program** (`engine.ts`, `enginePackage.ts`). Chief runs on a Claude Code of its own, never the person's. It comes from npm
  the first time a Pro is on this computer, or on another while this one thinks, by a fixed address, and runs only where the archive's sha512 and the program's sha256 are
  the ones in the code. A fetch that moves is never cut, however slow; one that is goes on where it stopped, after 5 s, then ever later,
  up to 10 minutes. Three packages that are not the pinned one, or 600 MB for nothing, rest it for a day, and who asks hears "I can't finish setting up today. I'll try again tomorrow." Until it is there Chief says so once, "I'm still getting ready. Give me a few minutes.", listens on, and
  answers what they asked meanwhile once it can think (12 questions at most, for an hour, `brain/talk/self.ts`). An order is told as not
  sent, and is never sent later. A start that finds the program there says nothing of it: what they say in the second or two of that
  look waits for it, and is answered as any.
- **A new version**, in a test build (`-dev`), says once that it runs, as soon as it can think and is heard: "The new version is
  on. Ready when you are." To a "What's new?" right after that, and to whoever asks what this version brings, code says it: a thing or two
  that they see or hear. That is one constant, `WHATS_NEW` in `brain/opening.ts`, **set anew with each release**, in both languages.
- **"Is the demo ready?"** (`brain/askedFor.ts`): what they asked each agent for about it in the last 14 days, typed or through Chief, the newest of
  each and six agents at most, against what that agent has written since. Our own model says of each whether it is there (5 s at most,
  `prompts/asked-for.md`), code says the answer: first what is not there, three aloud. An agent that has not said a word of it is told as that,
  "I've heard nothing from Mail yet", never as not done; one alone that waits for them is told with its question, and what they say next answers that ("Radar needs to know: shrink the tiles, or load them later?"), beside others with what it is about; and "All of it is done" is said only where each has said so. Chief asks those that
  were silent, three at most, and none that has just answered: "I'm asking Mail."; of more it offers to. With the model away: whom they asked for what, and when. Nothing
  of it is stored. Where nobody was asked for it, or it is an agent's own name, it is answered as before.
- **Why they wanted something no agent can know** (`brain/whyTheirs.ts`). "What was the reason for that change?", behind an order of their own in this talk, goes to nobody: "You asked for it yourself, and you did not say why.", or
  the reason in their own words where they gave one. So does a "why" all of whose words stand in that order: "Why was the lunch moved to one?" Of a change that an agent made, or where they have spoken of something else since, it is still asked.
- **What Chief does not know and an agent would, it asks that agent** at once, in their own words (`asksIt` in `brain/talk/says.ts`): "I'm asking Shop." Where the judge of the room leans to somebody else, Chief only offers to. Only what they asked
  themselves, with a question mark, and nothing that has anything done. The same question goes to the same agent once in an hour: after that "I've asked Shop, and it has not
  answered yet." Whom to ask the model tells, or that it was asked for that very thing. Where it only says that nobody has said it, or asks in words alone
  whether to ask, code knows whose matter it is (`whoKnows`): the agent named there, or the one whose question that is of. Where code has a guess, that agent is named in the question or shares two words with it;
  by one word alone it is offered: "Where do swallows go in winter?" is none for the winter catalogue. Beside an order such an offer holds what they ask, and nothing else that they said. So is a question about what an agent asks them, "Start it tonight?"
  "How long does it take?": its own agent is asked, and the decision stays open. What looks right, is nicer or worth it (`asksTaste`) is theirs to weigh: it goes to nobody, and Chief talks on. "Why not turn it off?" has something done, and is offered. Who only thinks aloud ("or was it
  the other one.") hears nothing (`thinksAloud`, `brain/heard.ts`), and a plain no to what would be added goes at once (`isNotAdded`, `brain/lasting.ts`). The answer comes by itself. The "có" of "Có bản sao không?" is no yes (`asksIfAny`, `brain/heard.ts`);
  that of "Có, sao không" is one.
  A number, a time, a place or for whom something is, which stands in an order of theirs of the last day, goes to nobody either (`standsInOrder` in `brain/trueWords.ts`): "How many did we put aside?" has "Eighteen, as you told Shop; it has not confirmed that yet.",
  and where the model only says that nobody has said, code tells that order. How many are left, or whether it is done, is still its agent's to say. The model is given such an order only where nothing came back on it (`ordersFor`): what its agent
  has worked by since is told as it stands. Behind "Forget the whistles." the order before it is given as taken back, and is not told as if it stood.
  Whether an order takes back or changes one of the three before it to that agent, or is one of its own, a one-word question tells (`changed`, `brain/changed.ts`), asked in the background once the order is sent: "Tomorrow morning is better." changes
  the gate at noon. No answer waits for it. Its word is kept beside the order, by times alone (`brain/talk/makes.ts`), and is there after a start and at the other computers. Of one that is further back, or where the word is late or unsure, lists of how one says so tell (`brain/trueWords.ts`).
  Two orders of one breath are two, and an answer to what an agent asks is not read so. Where an order has two things and one is called off, it is changed. The model is told
  what changed it beside the order, also where search finds it. Of two orders in one minute each is told once.
  Measure: `npx tsx src/chief/brain/testing/changedScore.ts`.
  Who says that an agent is asked has asked it (`promisedAsk` in `brain/speech.ts`): and where there is none to ask, that is not said.
  An order and a question in one breath both go, the question to who would know: "Sent to Docs! I'm asking Shop what it is called."
  What they lean to, want, chose or said themselves goes to no agent, and Chief does not offer to ask (`asksOwnMind` in `brain/ownMind.ts`): it answers from the talk, or says "You have not told me that yet." Nor is it a gap in an
  answer that they have not told an agent something (`saysTheyKeptIt`). After "Don't tell Shop yet" no question goes to Shop by itself, however long ago that was: Chief offers to ask, and it goes with their yes, or as an order of
  theirs (`isKeptFrom`), until they lift it ("You can tell Shop now.") or tell Shop the thing themselves.
- **"Is it ready?" with nobody named** (`brain/whose.ts`): whose work that is code decides, and no model picks one. It is of the agent that was just spoken
  of, else of the one they asked for something in the last hour, themselves or through Chief, else of the one Chief sent something to last. Where two or
  more fit they are asked, "Which one, Docs or Site?", and the name they say then is the answer to that alone: it sends nothing. With a question just
  put to them it is of that, and nothing is asked back.
- **What they say to a question of Chief's is read once, and done** (`brain/talk/answer.ts`, `brain/reads.ts`). It stands before an agent's question, an idea, an order asked back, a second yes and
  "to all of them?". The model that holds the talk tells in one word what their words are to it, with what was said since it was put, also of a bare "yes": it is to what Chief
  said last ("So no chairs?" "Yes." is the no). One of its ways goes at once, with their "but" behind it ("Yes, but put the tax on its own line."), their own words go as they said them, with what was said since, later puts it off, over closes it and its agent hears that. It closes only on what they state (`brain/gone.ts`, one word more, asked only where it may matter): who wonders
  ("I thought it was at the top already.") settles nothing, "Có rồi, khỏi cần." is no yes, and who takes the answer back ("Sure. Hmm, scrap that.") has said nothing: the question waits.
  To a question that asks to drop something, "Ừ, bỏ đi.", "Yes, forget it." and "Drop it." are the yes and never its end (`yesToDrop`), and are read back like any other yes where it cannot be taken back. What is no answer sends nothing, and is answered as if nothing had been asked. Sure of nothing, Chief asks once, short
  ("Do it, yes?"), and does what is likeliest then. No word goes on that reader alone: a yes also needs
  the judge of `brain/settled.ts`, and a no in which code sees none is asked back,
  short, where that judge sees none either ("That was my phone, sorry." had gone as "No, wait with it"). No rule of words weighs it again: on 2026-12-31 an idea got six yeses and never went, as each time another rule asked back. Before
  something is deleted, paid or published it is asked once more, in one short question, and never a third time.
  A yes to that with a question behind it ("Yes, are they backed up?") is a question first (`questionBehind` in `brain/talk/byCode.ts`): it is heard by itself, without the yes, and nothing goes. "Did we not pay that last week?" is one for the agent whose question it is, unless what it wrote tells: that Chief finds nothing of it is no answer (`foundNothing`, `brain/anew.ts`). Where Chief answers it, the order is read
  back behind the answer, without the question, and the next yes sends it. Where nobody has told the answer, the agent that asked is asked just that, and what it asked stays open. A limit, a choice or "ask me later" beside the yes is more
  than a question, and is weighed as before; "yes, why not" and "yes, can you do it now?" are a yes. What can be taken back goes with its yes where the question behind it is surely of something else.
  A yes with an order for another agent behind it ("Yes, and tell Garden to stop.") is both, whether a full stop, a comma or "and" stands between them (`yesAnd` in `brain/other.ts`): the recognizer sets those as it likes. What was asked gets the yes,
  Garden its order, and both are said. What cannot be taken back is still read back first: the order for the other goes, and the read-back comes behind it. Once it was read back it goes at once only where the order is over in itself ("tell Garden to stop", "to go on now") and
  "and" or a full stop stands before it. Behind any other ("… to make a backup", "… to stop, keep the drafts", "… to stop. Only the old ones.") more may be said that is of the first, in words that nobody can list: all of it is heard as what they want of the other, with the first left out, and that is asked once more. Of an order that is over in itself only its own words are heard so. What they say beside the order is read back with it, unless it went with an order that more may be said of ("… delete the old drafts, only the ones from May?"), and where it takes the first back ("Keep the drafts.") that is not asked again: they hear that nothing went. Only what is plainly small talk ("I'm off to lunch.") is left out. A word of their own day ("I need a coffee.") is no part of what is asked again either. To an everyday question the yes goes at once whatever stands behind the order ("… to write the report. Keep it short."), with what plainly limits it, and both are said; where they take it back only the order goes, and they hear that. What is neither is asked about: nobody can list how a yes is taken back. A "no" that runs on into what they say is a word of that and no second answer ("Yes, no videos.", "Ừ, không phải hôm nay."): it is read back, and said after a sending, with its "no". What is to stay is a limit too, however sure the yes before it is ("Yes. The videos stay.", "Yes, I still need the May ones."), and a reason is none ("Yes, we need the space."). Such a limit is read back whatever the reader of answers takes those words for. A limit may name another agent ("Yes. Garden's stay."): it is read back with the rest like any other, and what cannot be taken back never goes without it. A bare "yes" right behind "Nothing went to Shop yet" only has the question put again. However the order for the other is put ("I'd like Garden to …", "Garden, fix …"), and with small talk before the yes, it is one; where more than its plain form is said, what cannot be taken back is asked once more. "Okay, tell Garden to stop.",
  "yes tell Garden to stop" and "yes, but tell Garden to stop first" are hardly a yes either. "Yeah so tell Garden to stop" is none. An order with a word behind it that turns the yes ("… but not yet", "… no, wait") is not taken apart, and "yes, let Garden do it" is no order beside the first: it says who is to have it.
- **How long they have, and when Chief asks again, are two times** (`brain/deadline.ts`). "How long do I have?" and "Who changed that deadline?" are of what is being talked of (`matterOf`), never of a question that only lies before them: of an agent with none open the model answers from its notes. `due` is the agent's own: Chief moves it for nobody. `until` is Chief's own reminder, and is never past `due`, whoever puts it off
  (`decisions.close`): "Remind me at four." to what is needed by half past two gets "4 pm would be too late. Florist needs your answer by 2:30 pm. I'll remind you at 2:22 pm." A question puts nothing off: "How long do I have to decide?", "Why does it have to be
  now?" and "Còn bao lâu để chọn?" are answered, whatever the small reader or the model takes them for (`asksOnly`), and so are "Can this wait until Friday?" and a bare "Tonight?", which had put off all that waited; "Can we do this later?" and "How long have I got? Ask me later." do put it off, and a time is the answer where Chief had asked when. Code says how long they have and until
  when: "About 24 minutes. Florist needs your answer by 2:30 pm.", or that it has passed. What the agent does by itself at a time is the time to answer it by, and is said as that: "About 24 minutes. Florist will take the roses at 2:30 pm unless you say otherwise." That is so only where the agent itself does it and waits on the person's own word, and it is said only in words that can be said again as they are, else "Florist needs your answer by 2:30 pm."; a mere default is a deadline only where the record has its time. Chief never says that there is none: "I haven't seen a deadline from Florist.", and where a time stands among what it knows, "Florist mentioned 5:40 pm. I'm not sure that's the deadline." "Who moved the deadline?" gets what is so of both times, and blames nobody: "Nobody changed it. It's still 2:30 pm."; where the time to ask again was Chief's own choice it says so: "I moved my reminder to 5 pm. Florist's deadline is still 8 pm." Asked again at once, each is said in other, fewer words ("By 2:30 pm."), never the same line twice running. The model is told both times, each by whose it is.
- **A reminder with a name in it is set as one without** (`remindedOf`, `brain/talk/byCode.ts`): "Remind me about Tower's question at 6:05", "Ask me about the clock sound at six" and "Nhắc anh vụ của Tower lúc 6 giờ 5" put off what waits of
  the agent, or on the thing, that they name, and nothing else that is before them. With an order or an answer beside it ("… at six, and stop the build") code puts nothing off and the model hears it all; so with something else that only has the agent's name in it ("the meeting with Tower"). "I can't set reminders yet." is only for something of their own ("to feed the cat"). "5 giờ" is five o'clock, and "5 giờ nữa" five hours.
- **What goes on a yes to an idea is what they heard** (`ideaText` in `brain/initiative.ts`): the idea as Chief put it, what was said of it since, and what they said to it, word for word. The
  order that Chief had in mind stays in the record, and is not sent.
- **Whom an order is for is the model's alone to tell** (`brain/saidWhom.ts`), as they call an agent whatever they like. Code holds the border. "It" is one agent, however many the model
  calls. It is the one in what Chief said last ("Did Docs get it from Site?" "Site has sent it." "Tell it to add the prices."), or whose question that was, though it was
  asked without a name (`justOf`). Once others came up behind that question, by name or as "both", it is not that one's any more (`othersCame`). That holds for an order as for what a reader takes for an answer (`notItsAsker`): it goes to the one that came up, or they are asked which one, by name where that is known. "Them" and "both" are all of those that were just named, and get it at once. The name alone finishes what they said, and a yes or a no to "Which one, Garden or Shop?" is to nothing else, whether code or the model asks it (`asksWhichOf`). Chief asks no "Should I tell it to stop?" either: it says the name, or asks whom. The model is told so, and nobody is asked. Only where Chief had just named two they are asked which one. An exchange of another talk, more than ten minutes ago, counts for
  nothing there. "Them" and "both" are those just spoken of: the two that they named last, also to somebody else within the minute before ("Site and Docs were quick today.", in a voice as near as theirs, of which nothing else is taken: `namesTwo`; where Chief had just told of others, only they can say which, and while an order waits on Chief's question it counts for nothing), else those that Chief told of, and of one that has written nothing Chief has no news, so that counts for
  nobody. "The first two", "the last one", "the other one", "hai đứa đầu" are those who stand there in what was said last of several, and "the other one" is whom they did not speak of last. Where that,
  or "both", fits more of them, it goes to nobody, whichever the model picks: "Which one, Site, Shop or Docs?" (`whomTheyMean`). Where Chief's
  own words left only two, or only one, it is for these and no other: "Ribbon and Otter are. Lamp is done." Two names that only stand side by side are no such two. Whom Chief had just offered to tell is not "the other one", and gets it only by a yes. "Both." to that question asks which two, and "All of them." are those it named. Of an order that went in part,
  the part for one who got nothing waits with Chief's question about whom that is (`rest`): "Sent to Site! The other one is Shop, right?" "Yes." sends it to Shop, and Site gets nothing twice.
  A yes to a question with names in it is for these, whatever they had called them before. Where Chief asks only for whom ("Did you mean Site and Docs?", "both Site and Docs, or only one of the two?"), that yes sends what they had ordered. Another gets nothing, and the model hears whom they mean. With nobody just spoken of, "both" lacks which two, and "them" is asked once: "All eight?", or, of one that the model picked, "Who should I tell?". Words that say all of them
  ("everyone", "all of you", "cả nhóm", "đứa nào cũng") go to all at once, without those they leave out ("all but Lamp"). Else they are asked which one. A name that stands there as any other
  word may, in small letters or at the head of a sentence, is told to the model with what they said. Where they spoke of another too and it got nothing,
  by its name or as "the other one" of two just spoken of, the model hears that once the order went, and has the time to call `tell` for that one. Where it does not, another reader is asked
  whether an order for that one is in their words (`brain/orders.ts`), and if so Chief asks: "What should I tell Shop?" Not of one that has just this order, by the same recording made out shorter or within two minutes: "Tell Shop to wait.", and then "Tell Shop and Docs to wait." Orders for two in one breath are never told of as if all went. What only begins a sentence is nobody's name: "Well,", "Also," or "Oh," before the second order had been taken for somebody in the room, and that order was lost (`NO_PERSON`, `brain/room.ts`).
- **Of those a talk is about, one is told by its place** (`inOrderOf`, `justOf` in `brain/saidWhom.ts`). Agents that came up one after the other stand in the order they came: "Ask the first one if it can go on." is for the one that came up first,
  never for whoever was spoken of last, and where nobody can tell nothing goes. "Ask it" and "ask them" are for the one agent in the last that was said. "Which of the two is further along?" is answered of these, by name: the model hears who they are, in order.
  Such an order is heard with the name in its place (`byItsName`), as "Ask the first one if it can go on." told an agent nothing; "The first one, ask it if it can go on." is the same. "Tell them the second one." is an answer to the one just spoken of: where that one's question was not put to them, it is put, and nothing goes to whoever had asked before.
  "Them" is one agent where the last that was said is about one alone (`themIn` in `brain/saidWhom.ts`), and nobody else is asked for then: "both" is two.
  "Yes, send it, and ask them how long it takes.", to what was read back (`yesWithMore` in `brain/second.ts`), is a plain yes where that is in there already.
  So is a yes that only says what goes once more: "Yes, three tins, not four." (`yesInItsWords`). It is held to what would go, never to the question, as that names the
  other choice too. Each part of it stands there in one piece ("three lists" is not in "two lists at three"), what stands behind "not" or "except" counts the other
  way round, and where more than one thing goes, or one in place of another, a part of it is asked about. Without a yes it may be Chief's own voice, heard again:
  "Friday." is asked about in short, "On Friday, yes?" (`goesSaid`), and sends nothing. An option chosen by its place, "the second one", is read back alone:
  "should I tell Ledger: on Monday?" (`placeOf`). A place that is not its own is still heard.
- **What was read back waits for their yes, whatever they only ask in between** (`brain/stillWaits.ts`). "What exactly did you tell them?" "Nothing yet." "Send it through, then." is to the read-back, and never to
  what they had put aside before it, which had gone (2026-12-31). What cannot be taken back is read back once more before it goes. The model is told what waits, so that it does not tell it wrong.
  With nothing read back, "send it" does not say which, and they are asked.
  Where it is not, it is one thing more, and only that is put to the order.
  Of two options it is the same (`understood` in `brain/heard.ts`): "The other one." is the one that Chief did not just speak of, "the first" and "the second" go by the order they were said in, and "Not that one, the other." is an answer, and no refusal.
- **"Did Shop get that?" is of what was just spoken of** (`brain/whatThat.ts`), and so are "Does Shop know that?" and "Is that with Shop?". Where they had said it and nothing went, they hear "Shop doesn't have that yet." and are asked right there whether, or which, it is to have:
  Shop had been told something else in another talk, and "Shop has it." was said of that (2027-01-01). What did arrive is told with what it was, "Shop has it: reserve the red trailer.", as they walk away on that sentence. What went to another is told as that.
- **"What did you just tell Shop?" is of this talk alone** (`toldThen` in `brain/speech.ts`), or of the last two minutes. Where nothing went to Shop in it, they hear that, and the last one with its hour: "Nothing to Shop in this talk. The last was today at
  6:03: I told Shop to …". It had been told as if it had just gone, to who had that moment lost an order (2026-12-31). What went more than ten minutes ago is told with its hour in any talk.
- **In a talk about an agent a question with a name that sounds like its own is about it** (`ofTalk` in `brain/nearName.ts`): "What did you just tell Shaw?", in a talk about Shop. Nobody is asked "Shop?" first, as nothing goes to anybody by it. An order goes there at once
  where the talk's model takes the word for that name, and what they hear says whom it went to. A name that the talk itself has brought up as another's is no agent's (`isOwnWord`). An agent's name that is written right is no doubted word, whatever the recognizer thinks of it: "Tell Shop to draft a sign." goes without a question for that.
- **An order that names nobody goes to nobody** (`brain/which.ts`). "Tell them to stop.", with no agent spoken of before, went to one at random. "Them" code tells by itself, and "it" where the talk names nobody and the order is of nothing that the picked one wrote or was told last; "them" as above: of two just spoken of nobody asks which, also where they are told one by one, and where one alone was told the model hears who the other is. Of any other words, in the moment in which the message is read it is
  asked, by itself, whether they left open which one they mean: with the agent that was picked, what was said last by and to it, and the names of others. Then they hear "Who should I tell
  to stop?", or of anything but a stop "Who should I tell?", once, and the order goes to the one they name. It is not asked where they mean all of them, stand on that agent's question, or answer "Which one?".
- **Several agents, and something of its own for each** (`brain/eachOwn.ts`): "Ask Garden to publish the trail map and Bakery to publish the muffin menu." Whose words are whose is told by where the names stand, and no agent gets words that stand
  with the name of another, whatever the model writes. One `tell` for both goes only where both are told the same ("Ask Garden and Bakery to rest.", "and Bakery too", "both", "each"); one that says itself who gets what goes to each alone, and any other is written again by the
  model, one for each. Where it cannot be told whose a part is, nothing goes and they are asked. Everyday things go at once, each to its own. What cannot be taken back is read back for all of them in one question, "Should I ask Garden to publish the trail map, and Bakery to
  publish the muffin menu?", and one yes sends each its own. What one of them keeps or does besides is a part of its own order ("…, but Garden should keep the trail map."): it is in the question and in what goes, also where the model leaves it out. Where the model writes of one alone, or of none, the
  question is made of what they said, for each that has nothing yet (`eachAsked`, `owedOf`): they are not asked to say it all again. What is to be done behind a "when you are done, …" is an order as it is without that. So it is where one of the judges is late, fails or is not sure of one of them: that one stands in the same question. An everyday one that the model forgets goes at once only in the plain form, "tell Garden to … and (tell) Bakery to …" (`orderedOf`): with a time or a condition, "when that is done tell Bakery to fold it", they are asked with that in it ("… to fold it when that is done?"), and so it goes;
  "Bakery will fold it", "I'll tell Bakery myself" and "còn Bakery để mai" are no order: nobody is told, and nobody is asked. Where each of them has a thing to do in the same
  form ("Garden can publish the report, and Bakery can delete the orders", "Can Garden …, and can Bakery …?"), all of them stand in the question, also those the model left out. Every order that was heard is sent, or asked, or asked next
  (`brain/noneLost.spec.ts` counts them). What is too long for one question, or cannot be said as one ("Tell Garden the map is wrong, and Bakery to publish the menu."), is asked one after the other, the next right behind the answer to the first (`next`, `brain/second.ts`). An answer may take some of it, "Yes, but not Bakery.",
  "only the map", "the map yes, the menu no" (`someOf`): what it takes goes as it was read back, and nothing of the rest; "not Bakery" alone is no yes to Garden's, which is asked by itself. Who is left out in so many words, "Docs not yet", "don't ask Docs", gets nothing, and has no part there (`leftAlone`), also where the model writes the order for it (`notFor`) and where they say so behind the read-back: that is read back anew for the others; "tell Docs not to print it" is an order. "And hang it up" may say what "it" is, out of the part for another. "But Harbor needs the seed list" is a limit for those who were told, and no order to Harbor.
  What the model left out of an order that is read back is put to it as they said it, for one agent and for several (`brain/lostLimit.ts`): "… and keep the map", "but not before Friday". Only what is surely a limit to that order is, a thing, a part, a time or a condition of it in a shape that is known there; "no rush" and "but thanks" are none. Each has only what stands in its own part. Where the model has a limit in it already, or other words than theirs, where they take it back in the same breath, or where it is not sure, the order stays as the model wrote it. The limit that was read back, said once more, is a yes to it; "delete the map too" takes it out again, where code had put it there, and that is read back (`goesToo`): any other word, a hurry or "print the map too", leaves it standing, and a limit that the model wrote is never taken out. Who has an order of their own in that breath is not left out by what another's order says of them; "No, not Ribbon." behind it takes them out. A limit behind that, or one of them alone, is read back anew. Beneath its order each reads its own part of what was said aloud, and nothing of it where the cut is not sure. "Yes, but not before six." is read back anew with that in the order of each it is for, and goes with their next yes; where the model leaves it out, nothing goes and they are asked.
- **Several things for one agent** (`filledUp`, `brain/eachOwn.ts`): "Ask Shop how many pages there are, then close the window." Where the model tells it some of them, what is missing is put to that in their own words, where they said it, and
  both go, and are said: "Asked Shop: how many pages are there, then close the window." With a time or a condition in the missing part, or what cannot be taken back, all of it is read back first. What is for Chief is no part ("and tell me", "and is the price page live?"), and neither is a limit (`brain/lostLimit.ts`). As many things as
  they gave it, in other words, are all of it. Nothing is put to it where
  any of the breath may be for somebody else, whether an agent is called so or not ("And Barkley, …", "and have my brother …", "then I …"), may be for Chief or the answer to a question that waits, or where the model does something by another call. What an agent is asked has no "to" in the read-back (`asksToKnow`, `brain/second.ts`): "Should I ask Shop how many pages there are?"
  What "then", "after that", "as well as" and "but first" join is for the same one. A sentence of its own behind the order, that names nobody, may be for Chief or for somebody in the room as well ("Garden, water the plants. Count the chairs.",
  "Close the door, please."): where the model leaves it out it is never put into the order. The order goes, and they are asked that alone, once ("Told Garden: water the plants. Should I ask Garden to count the chairs?"); a yes sends it.
  Where something in it cannot be taken back, all of it is read back in one question. What is plainly for Chief is neither sent nor asked: "Stop.", "Turn it up.", "Read me the news.", "Skip the next question.", "Switch to quiet.",
  "Put milk on my list.". How loud it is, and which mode it is in ("switch to auto mode", "ask mode"), Chief sets as it does when that is all they say, and says so; "dark mode" is the agent's. Of what it cannot do they hear that: "As for "skip the next question", I can't do that yet." (`brain/ofChief.ts`). "Stop.", "Thanks a lot." and "Tell me when it is done." need no word.
- **All of it is for the one that is called.** "Garden, when you are done, tell Bakery to start." and "Garden, ask Bakery for the list and print it." are Garden's, whole, though Bakery is named. Where the model tells
  Bakery a part of it, without the time in it or out of several things, all of it goes to Garden instead; where it tells nobody, they are asked for Garden.
  So it is without a comma ("Tell Garden to start when Bakery is done."), and with an agent called like a thing ("Ask Garden to send the docs to Dana.").
  It ends with a question to Chief, with what is taken back, and where another is named: "How is Site doing?" behind it is none of Garden's. What stands in a sentence of its own behind it is asked about, as above.
  "…, and tell Bakery to do the same", "and Bakery too" and "and the same for Bakery" are told to Bakery as well (`sameTold`); "send it to Bakery too" is Garden's.
  Where the model tells one of them alone, or nobody, they are asked for who is left (`sameFor`): "Should I ask Bakery to print the map?".
  Only who stands behind the order counts: in "send the map to Shop, and Bakery too" Shop is whom it goes to, and "the docs too" is one more thing, unless the model left it out
  of what it told Garden: then nobody has it, and it may be somebody. In "to Shop and Bakery too", with no comma, the map goes to Bakery as well.
  Bakery hears nothing of Garden, so "the same" goes to it as what it is (`theSameFor`, `brain/theSame.ts`): "print the map", also where the model wrote "Do the same." or "Làm y vậy.", and where Garden was told that
  in what they said just before, within two minutes, and "Bakery too.", "Same for Bakery." or "Now Bakery." is all they say now. With more behind it ("the same with the menu") it goes as they said it.
  "Garden printed the map, tell Bakery to do the same." is "print the map" to Bakery. Where that cannot be said as an order, or is of an "it" that only Garden knows ("Make it blue."), nothing goes and they are asked what.
  "… and let Bakery know" and "… and tell Bakery about it" are for Garden to do, and never lost.
- **What "it" is.** "Tell Garden to print the map and ask Bakery how long it takes." asks Bakery how long it takes to print the map: it had heard of no map. Behind a question ("Ask Garden how many pages there are and ask Bakery how long it takes.") it is left as they said it.
- **A clock is no agent's** (`brain/ownClock.ts`): of "Garden, water the plants, and set a timer for ten minutes." Garden gets what is its own, without the timer, in the order, in what is read back and in the quote of what was said; they hear "Told Garden:
  water the plants. I can't set reminders yet." So it is with "remind me …" and "wake me …" beside an order. "Garden, set a timer for ten minutes." is for Garden, and so is a timer that belongs on a page. What Chief itself cannot do it says then; that Garden "can't either"
  is left out, as nobody knows that before Garden is asked (`withoutTheirs`).
- **Words that name nobody, right behind an order, belong to that order** (`justTold`, `brain/talk/byCode.ts`): what was told last comes first, and a question of another agent that waits comes after. "Make it two." goes to the one that has just got it. Where only how many is said ("Actually, all of
  them.", "Just the two.", "Hai đi.", `isOnlyHowMany`), it may be of either, and they are asked once whether it is for that one. Where the model gives such words to another agent, the door sends nothing and they are asked the same. A name, or the words of the question that waits, still says whose it is. What an agent is answered has beneath it only what was said since its question, and nothing of an order that went to another alone (`sinceOwn`, `brain/talk/answer.ts`).
- **An offer for one agent, and they say more of them** ("tell both", "kêu tụi nó …"): that is no yes to it but an order of its own (`isForMore` in `brain/saidWhom.ts`), and the offer is off.
- **An answer that went is said with what and to whom** (`answerSaid`, `brain/speech.ts`), in one breath: "Navy, sent to Shop.", so that a wrong one can be taken back. It is said whole or not at all: no more than
  six words, twelve in Vietnamese, and none with a limit in it ("all of it but the prices"), else it is "Told Shop: all of it but the prices." A bare yes is said by what it is a yes to ("Print it, sent to Shop."), for that is what went.
  Where the words that went would be another thing out of Chief's mouth ("I'll do it", "Wait", "Tomorrow"), or are no more than a yes, it is "Told Shop: tomorrow.", as it is of an order. Words that hide a secret, or are in the other language, are not said: "Sent to Shop!".
- **Nothing goes that they do not want told now** (`brain/settled.ts`). What they choose is one thing, and whether its agent is to hear it now another: "Circles, but keep that between us." chooses, "I'm
  leaning towards circles." does not yet. The small judge is asked for one word beside what else is asked, of every answer that says more than an option or a yes, of what they say to an offer or an idea of
  Chief's, and of every order, at the one door that all of them leave by (`give` and `tell` in `brain/deliver.ts`). `hold`: nothing goes, no question is put that a yes would send, Chief says "I won't tell
  Shop yet.", and the question stays open. `later`, an order for another time or on a word of theirs: "Tell Shop now: print the map tomorrow?", with the thing and the day in it, as Chief cannot keep a time; where Shop does it instead of the one that asked, that one is told with their yes. `open`: the talk goes on. No surer than that, or no word
  in time: "Send circles to Shop?", and an offer of Chief's is put once more. Words of their own to an idea or an offer are held to it as well, by whatever way they would go, a plan and a warning too: only a bare yes goes without it. That the thing itself is to wait ("Not yet, finish the text first.") is the answer, and goes, where the reader of answers takes it for time that they want themselves too. What puts it off to Chief ("Remind me at 4.", "Not now.", "Let me look first.") never goes, whatever the judge says (`waitsForWork`, `brain/talk/byCode.ts`). And "No?" or "Yes?" may ask: it is asked back, as "Circles?" is. So is an answer to an offer of Chief's whose reader was late: read once more, "Yes, twice as big." goes, and is not asked for again. What only tells how it is with an agent ("Shop crashes on Mondays.") is no order either; "Remind Shop to save the photos." is one, for now. Of 110 made-up sentences that must not go one went, such a telling, and of 121 others 118 did
  A remark that names no agent and orders nothing goes to nobody by itself, though the judge takes it for settled, where the reader of orders (`brain/orders.ts`) finds none in it: "By the way, the pictures from 2022 are still needed." is asked where it is of what that agent does or is talked of ("Tell Cleaner: ...?"), and stays a remark where it is of nobody's work. Right behind an order to that agent, or as an answer, it goes as before. What is plainly to be done ("Looks good, go on.", "Everybody, save your work.") is an order whatever that reader says, and with no word from it nothing is held back.
  An order to do something, whole and in no other words than theirs, is not undecided, though it names nobody ("Run only the payment tests.", `settledAs`); that it is to wait is for the judge alone.
  What they tell of themselves has its time in it ("Let it know I am out until noon.", `tellsOfThemselves`): behind an open question too that goes as it is, and answers nothing.
  Nor is what has the form of a question or a wish and is an order by the reader of orders ("Can Shop come up with a name?", "I'd rather Shop did it."): where the judge wavers it goes, and only that it is to wait holds it back.
  Who is asked for something reads just that, and is not told to go and ask: "Ask Docs for a title" reaches Docs as "Give me a title.", "Ask Docs whether it is done" as that question or as "Tell me whether it is done.", and it is read back so ("Shall I tell Docs: give me a title?"). "Tell Docs to ask Mia for a title" stays as it is (`askedOf` in `brain/speech.ts`).
  "No, let Lamp do it.", "No, stop. Let Lamp do it." and "Không, để Lamp làm." hand over what was asked, and an everyday thing goes to Lamp at once; "Không để Lamp làm." and "Not now, let Lamp do it." are asked about. An order to another is no answer to a question that waits, whatever stays in it: "Ask Lamp to draw the map, but keep it small.", "Lamp should draw it, all but the last one." and "Lamp, keep the map." go to Lamp, whatever the reader takes them for (`ordersOther`, `brain/other.ts`), and so do "Let Lamp …", "I want Lamp to …", "Lamp can …" and "Để Lamp …" (`orderToOne`, `brain/orderToOne.ts`); where the model lets one lie, they are asked about it. "Lamp still needs the boat folder" and "Lamp should have a copy first" are of the question: a limit, which stands in what is read back. Where the question has that name itself, or a yes or a no stands before it, they may be the answer. So is what has to be before it ("Ask Lamp first.", "Wait for Lamp.", "Sure, but Lamp should have a copy first.", `limitsByOther`), until Lamp was asked. In "No, let Lamp draw the map." the no is the answer, and the order goes to Lamp (`noAhead`), with no stop to hear as well ("Not now Lamp draw the map."), behind a read-back as well, of which nothing goes. Each part is heard, weighed and quoted alone, whatever a reader makes of the whole; a no that nobody is sure of leaves the question open, and the order goes all the same; where the model lets the order lie, Chief asks for it; "No, let Lamp do it.", "No, let Lamp do the deleting." and "Để Lamp xóa." are no second order: what was asked goes to Lamp, with the thing in it: at once where it is everyday and plainly handed over ("Let Lamp …", "Lamp should …"), and read back first behind a no, with a name alone, or where it cannot be taken back (`givenTo`, `givesPlainly`, `brain/other.ts`). The one that asked has one plain line at the same time, "Lamp takes care of it.", and waits no more: for a grave thing only once the yes has gone (`handedTo`, `brain/deliver.ts`). What goes has all of it: the sentence before, where "it" is named there, and the day they said. Asked "Did you tell Otter?", Chief says that line; and where the order only got there the second time, Otter is told then. "Delete them, but let Lamp keep the wedding." is for the one that asked, with that limit: it is read back whole at once, one yes sends it, and Lamp is told nothing (`behindOrder`, `brain/second.ts`). "No, keep the wedding. Let Lamp print the map." is both: Lamp prints it, and the delete is read back with what stays (`limitThen`, `brain/orderToOne.ts`). A sentence that begins with a no is the no: only a part that it names, less than what was asked, makes a limit of it. "No, don't delete anything.", "leave the folders alone" and "not today" name none, and nothing of the delete is read back (`namesPart`, `brain/someStay.ts`). "Not all of them.", "only some" and "not everything" say that some stay, and not which: that is never read back nor sent, with an order behind it or without, and no yes counts. Chief asks "Which ones should stay?", or "What should be left out?" where nothing is deleted, and only what they then name goes into what is read back; "All of them." is a no (`brain/someStay.ts`). "The others can all go" says no more than that (`takesRest`): whatever the model writes, it is read back and sent only with what stays, as they said it since the question was put to them or as it stood in the order read back before, or in one of the last four things they said, to that agent or to nobody (`justKept`); where nobody has said it, they are asked. And while a delete is open, what is to stay of it is read back in that delete and never offered as a message of its own (`withStays`, `brain/talk/asksBack.ts`). So it is with what can be put back, "Remove the 12 old drafts from the page?" (`takesAway`): their next words would take its place. "Yes" to Chief's own "Then they stay." is their no, and goes at once; only where it says "for now" the question is put off, and behind "Okay, that stays." the rest is read back with that one kept (`leavesAsIs`, `isForNow`, `brain/anew.ts`). "Yes" to "delete them, or leave them?" picks neither, however its agent put the two: they are asked which (`goesOrStays`, `brain/standsWith.ts`), once. A second "Yes" has the whole delete read back, and only the yes to that counts.
  An order to the one that asks, to take one of its options ("Tell Shop to use the paper cones.", to "Paper cones, 12 cents each, or waffle cones?"), is that choice, whoever reads it as what, and however its name was heard (`takesOne`, `brain/thatOne.ts`): only what cannot be taken back is read back. An order that pays or buys ("Tell Shop to pay five dollars for the pouch sample.") is more than that choice, whoever reads it as one: it is read back as they said it, once, and goes at their yes. Nor is an order to do another thing than it asks ("Tell Shop to draw the cloth pouch.") ever made into the option whose words are in it: it goes as an order. No agent gets "Tell Shop to …" of itself: it gets what it is to do (`orderTo`, `brain/speech.ts`). That somebody wants a part of it kept ("Yes, my wife wants to keep the soups.", "The soups should stay.") is no reason beside a yes, but a part of the answer: it is in what is read back and in what goes, whoever reads the words as what, and where nobody can read them at all (`saysWhatStays`, `brain/second.ts`). Right behind a read-back such words are for Chief, whoever the judge of whose words they are has them for. With no yes before them the reader comes first: a sure no or "later" to what was read back is one, and so is "Leave them alone.", whoever reads it (`staysOf`, `brain/second.ts`): nothing goes. Only then a part that they name goes into what is asked, and the order goes with it at a yes to that. Where the reader half hears a no and the words name a part, one short question says both ("None of it, or remove them, the soups should stay?"), and a bare yes to that sends nothing. What they said behind a read-back is never left out of the next one: neither where the talk's model wrote an order or picked an option without it (`withTheirs`, `brain/talk/asksBack.ts`), nor where its sentence was not said: then they are asked what Chief should say instead. What they said of a part stands with the question until it is settled (`brain/standsWith.ts`), also where Chief gave no answer to it (`unanswered`, `brain/talk/talking.ts`) and behind the read-back, which is then read once more with it, but not what Chief put to them for another agent. Their yes to what the model made of it ("Then keep those two and delete the rest?") settles that part alone: the whole is read back with it. A bare yes is never words of their own where it cannot be taken back: an agent is never told just "yes" to a delete. A "not" with a name of its own ("Don't delete Christmas.", "Not all of them.") is such a part and no refusal of the whole (`notThose`, `brain/second.ts`), and of several parts all stand. What somebody needs or wants is such a part ("The girl still needs the beach folder.", "Ben needs Christmas.", "I need to print a few first."), but for a short list of what is surely of their own day: "The dog needs a walk." is none, and neither is "I want Docs to draw the map.", which is an order to that one (`withoutOrders`, `brain/orderToOne.ts`; `needsIts`, `brain/second.ts`), and a reader that says nothing at all has picked nothing (`mostly`, `brain/reads.ts`). Where the talk's model asked it back in its own words ("So keep the beach folder, and delete the rest?"), a yes to that settles the part and sends nothing: code reads the whole back once, with the part in it, and the yes to that sends it. Nobody judges what the model's sentence meant, as it may say the reverse, or ask for something else. "The beach folder can go." is what goes, and is read back so ("but only the beach folder"); a yes to a sentence that leaves all of it as it is ("Leave all nine for now?") asks nothing about the order. A plain yes to the option that leaves it, where that alone was put to them ("Keep them?"), is that option, whoever reads it. Whatever else they said between the question and that yes, and that the question has no word of ("Sam is still using the boat pictures."), is in what is read back word for word, as no rule knows what it means. A small judge (`touches-it`, touchesIt.ts) is asked of each as the read-back is made: what it is sure is of something else ("I had noodles for lunch.") is left out, but never what somebody waits for, needs or uses ("The neighbor is waiting for the pie."), and with a doubt, or no answer in time, it is heard. So it is with what stands in one breath with the order ("Delete them, my knee still hurts."). An order for another beside it goes there, and what it says of the very thing that is asked about stays here ("Ask Lamp to draw the map, and keep the boat folder.", `tailOf`). What Chief had said to it decides nothing. So it is with what they said since something was read back; a short "Delete them?" of the model's is no read-back. What they said to another question stays with that one. Where it is too long to be read back whole, also as one "Yes, but ...", they are asked to say it shorter, as what goes is what they heard, and a bare "Yes." to that is asked the same once more. Where the judge has such words for the room's, right behind a question or a read-back whose yes deletes, pays, publishes, gives access or takes a protection away, and nobody else was heard, they are for Chief: they get an answer, and the same judge is asked of them. Who calls somebody by name speaks to that one, and with another voice near the judge is heard. "Save the wedding." has the form of an order and is no agent's: where the judge does not surely have it of something else, they hear "Got it.", and it stands there too. "Don't delete anything.", of which the reader gives nothing, is their no to all of it (`isNoToIt`, second.ts). "Delete all of them." and a no to the whole end that. "Delete all the others." and "Xóa hết mấy cái còn lại." do not: that is what is left beside what they need (`ofTheRest`, narrows.ts). What Chief itself said that stays is a limit as well, whatever the judge makes of their own words: "So keep the meatless ones, and delete the rest?" puts "but keep the meatless ones" into the read-back and into what goes, until they say no to it (`keptBy`, standsWith.ts). So do "All but the meatless ones?" and "Trừ mấy món chay, còn lại xóa nhé?"; "Only delete the fish ones?" puts "but only the fish ones" there. "Mấy cái khác thì xóa hết." is of the rest, as "còn lại" is, and takes back nothing of what stays. "Mấy tấm đám cưới thì đừng." names what stays too. Where Chief has only "those two" for it, their own words stand beside that and say which. Two things kept are both there, "but keep the cake ones and the soup", and what Chief goes on with behind a dash is no part of it. "I want to keep the soups." is no "Keep them" either (`keepsPart`): that option would keep all of it, so they are asked with their own words. And it is an answer, also where the reader has it for none (`sparesPart`): code reads it back at once, and one yes sends it; the model does not ask first what they meant. What they leave out of an order that was read back ("Yes. Garden stays.", to "delete the harbor and garden drafts") is not hung behind it, where the two would speak against each other: the model writes the one order that is left, "Delete only the harbor draft, and keep Garden.", and code holds it to what both said, with each thing that they leave out named only as what stays (`brain/oneOrder.ts`). That sentence is read back, and that very one goes. Where there is none in two seconds they are asked for the whole of it, and nothing goes. Its agent by name and a place in the list ("Shop, go with the second option.") answers the one question that Shop has open, once it was read out to them: it goes at once, as that option, and is said so ("Blue paper tickets, sent to Shop."). Where the question was not heard yet, they are asked (`placeFor` in `brain/readOut.ts`).
  Where Shop has two or more open, a place ("the second one", "the other one") or a yes does not say which question it is to: nothing goes, and Chief asks that once ("For the desk or the lantern booth?"). Their "the booth" then sends that place of that one, and it is said with its name. One case needs no asking: what Chief said just before was one of these questions alone. Who names the thing itself ("white tickets") is not asked either. Where they name another agent than the one that asks ("okay, Docs can do that", to Site's question), nothing goes, and Chief asks by the two names: "For Site, or for Docs?" At "Site." that one has what they had said, in their words; at "Docs." they hear what Docs itself asks (`whichAgentSaid`). The same holds at the door of sending, for what the talk's model decides or tells (`brain/whichOpen.ts`).
  What the model writes to an agent is held to their own words by code too, whatever its reader says (`tell` in `brain/deliver.ts`): a message that is a yes or a no is an answer to what that agent asked, and goes only
  where that yes or no is in their words (`isTheirYes`: "Open it.", "Tell Site to go ahead."), and else they are weighed as in `decide`. And where their words delete, end, pay or publish something and the message does not say so, their own words are read back.
  What was read back or offered is before them no more once they were silent for a minute, or cut it off before its last word. A yes to it within ten minutes ("Yes.", "Ừ.") sends nothing: the whole of it is asked anew, once, and the yes to that
  counts (`lapsed` in `brain/talk/talking.ts`). What an agent asked and cannot be taken back is read back at once then, as their yes to it (`putAnew` in `brain/talk/byCode.ts`), so that no third yes is needed. Both lists are short, and hold only what is clear (`brain/anew.ts`): how something else stands may be asked in between ("How is Garden doing?"), and only a plain yes to the whole of it counts. Behind that answer it is a bare "yes" alone, as "sounds good" and "do it" are to the answer. All else ends it: to say an order again costs a sentence, and one that comes back unasked costs trust. What was closed meanwhile is asked no more, and where Chief had said that it would do the other thing, its question comes again with that. Words that are only guessed at a pause change none of it before they are all.
  A question behind the yes to an order of theirs ("Yes, isn't that already paid?") that nobody has told, and that is of the order (`isOfIt`), goes to the agent that the order is for, by itself, and the order waits in the same way until they come back to it.
  A yes with the name of another behind it ("Yes. Tell Docs.", "Yes, Docs.", to "Shall I tell Shop: use the short title?") sends nothing to Shop: it goes to Docs at once, and to both where they say "too" or "and", as they named who gets it (`yesForOther` in `brain/other.ts`). What cannot be taken back is read back for Docs first. It is read before the words are parted, as the recognizer sets full stops as it likes: a full stop, a comma or none never changes who gets it. With something of its own to do ("Yes. And tell Docs to wait.") the yes stands, and the order is Docs's. Where it was Shop's own question, it is put once more.
  Where Chief asks for nothing but whom an order is ("The other one is Shop, right?", "Send that to both, or only one of them?"), a plain yes sends their own order there by code, also where no model answers (`saidYesToWhom` in `brain/saidWhom.ts`). "Shop or Docs?" is no yes to either, what they had said not to tell stays untold, and what cannot be taken back is still read back whole.
  (`testing/settledScore.ts`).
  Where that judge finds nothing decided and another finds an order in it, the order is not dropped without a word: they are asked for just that, by its agent's name, what they asked beside it goes to that agent or is answered, and their yes sends that order, whatever the judge says to it again. A yes that says more, "at some point", is weighed as any other. A whole order to an agent by its name is never answered with what waits: where the model called no tool, or what it sent was refused, it is asked once more, and then they hear that nothing went and are asked for just that.
- **Every message for an agent is read before it goes** (`brain/fits.ts`): whether it is what they want that agent to get now. The model that holds the talk is asked for one word, with the last
  eight lines of the talk and what went to whom then: it is so, says more than they did, is against it, is an order from before, or says nothing to do. It goes where that is likely enough (`LEAST`).
  What stands word for word in the order that they give now is none from before, whatever the word. Else nothing goes, and the model hears why; with no word in 2 s it is read back to them ("Three minds"). Of a word that only code can count, a number that nobody said, no model is asked: it does not go. What they
  said stands beneath the message, and before it the line in which they gave the order, where what they say now has none of its words.
- **What is asked of an order before it goes is asked as they pause** (`brain/plainOrder.ts`), where they say it plainly, "Tell Walnut to use the short title.": code makes the message of their words, which the model nearly always
  writes the same. It counts for that very message, to the same agents, alone. Where the model writes another that one is asked about as ever, and nothing goes by it. From the closed microphone to the first word it was 0.4 to 0.6 s in the middle, and is 0.1 s.
- **In Vietnamese Chief has no word for "I" and none for "you"** (`brain/pronouns.ts`): "Chief chỉ nói được với các agent thôi.", also to who calls themselves anh, chị, em, tao or mình. A reply with one is
  asked for once more without, and where it still has one, code leaves it out. So it does with all else that is said aloud, whichever model wrote it: what an agent asks, what is told by itself, what is read back, an agent on LIVE (`asHeard`, at the voice).
  What stands in quotes of an agent is said as it wrote it, and people who are spoken of keep theirs ("chị Loan", "anh ấy").
- **An order that the model did nothing with is found** (`brain/orders.ts`). "Every agent writes its tests first." shows none by its words, and "Got it, tests first." would be
  heard of an order that nobody got. So a one-word question is asked while the model answers: whether an order for an agent is in it. Only a sentence that states something waits for
  that, 0.3 s at most, and only where no tool was called; what an agent "can" do is an order by the same word, and what it "could" do is asked about; a question, a yes or a no and words for Chief itself ask nobody.
  It is asked once for the same words, and at their pause already where code itself waits for it (what an agent "can" do, a rule for all): asked only once they were through, 9 of 16 answers came too late for that 0.3 s.
  An agent's name with more than a question behind it is asked about as well: "Otter paints the gate first, and has Ribbon said anything new?" is an order and a question.
  Nor does an offer to ask an agent the question take the order's place, nor an answer of code's own to it ("Kêu Otter dùng hình nhỏ, còn ai đang chờ không?").
  Where the model answers the question alone, twice, they hear that the order did not go. Where there is one, the model is asked once more, with its
  tools, and of what it says then only what does not sound as if it went is heard (`claims.ts`). Who only asked when, where, which or how hears at once, with no such word waited for, what has nothing of a sending, a deed or a change in it. Who only asked something hears the answer also where nobody could say that in time, unless it has a word of a sending; where all of it is taken out they hear that it can't be said for sure, and not that there is no answer. That an agent was told or asked something, where by the record nothing went there of late and they did not write it there themselves, is left out with no check (`toldIn`); asked what each of them got when nothing went, they hear just that. What tells of an order that did go, to that agent and with no word that was not in it, needs no check (`tellsOfOrder`), nor does what Chief or an agent has just said (`standsIn`); of "…, as you asked Shop" where that never went to Shop only these words are left out (`withoutTold`). With no word in time, "It is fixed." and "Garden painted it for you." are left out too, unless they asked what was done. Where nobody could say, an agent's name in their words is taken for an order.
  What they want to have from an agent is an order to it as well: "I want a summary from Harbor." goes as "Send a summary.", also as a question ("Can I have a summary from Harbor?") and from all of them, and
  how Harbor stands is no answer to it. "I want to know how Harbor is doing" and what is new from one stay questions for Chief.
  What they only tell of an agent ("Lamp says the total is wrong") is met with nothing that sounds as if that one was at it now.
  What the model does send is not this reader's to judge: `fits` alone tells whether they want it, and "Mực says the total is wrong" tells of Mực.
- **Who calls somebody in the room by name hears nothing of Chief** (`isForPerson` in `brain/toWhom.ts`). "Felix, could you stop the music, please?" had been told whom Chief reaches, or asked who that is: with nobody else
  heard lately, code takes all words for Chief. Two words of the model tell, asked at once: whom they were for (`whom`), and whether a person is called by name (`called`, with the names of the agents: "Harper, run the tests" is an agent's name
  misheard). Nothing is said only where a name is called and the words were not clearly for Chief. Nothing with an agent's name in it is asked about, nor an answer to what Chief had just asked. What stands beside an order that went ("..., and Felix, the door please") is left alone the
  same way. Where nobody could say in time, they get their answer.
- **A name to "Which one?" is the one they pick, or one they rule out** (`brain/picks.ts`). The name alone picks it, also as "The kitchen, please.". Where they say more, a one-word question tells: "Docs is busy" rules Docs
  out, and Docs gets nothing. Of two it is the other then, of more they are asked among the rest, and where nobody could say, the one they named is read back. The order they
  answer to stays open also where only the model found it to be one, and a name alone is never half a sentence there.
  A name is of no language: "Shop nhé." leaves the talk in the one it is in.
- **A question beside an order** ("How many tests are red? And tell Lamp to go on.") is answered once the order went, also where the model looked it up in the same breath. Where nobody
  has said it, "Shall I ask Lamp?" is of that question alone: a yes sends it, and never the order again. Where the order is read back
  first, the question is answered before that (`Turn.answer`, `brain/talk/says.ts`): "It closes at six. Should I ask Garden to publish the map?" The model's answer is waited for only where they asked something, for 2.5 s at most; what
  its sources do not bear out, or what is of the order, is not said. Where words of the order may be missing, it is answered behind their yes. Where nobody can judge in time, the order alone is asked about, in its own words, and never the question with it.
  What the model answers is then said where it speaks of what they asked: no judge had called it wrong (`borne.ts`). Where the model
  only answers, the order behind it is asked about all the same (`besideAsk`), with its time, and never goes as a question. What they tell of an agent is no order: "I told Garden to print it",
  "anh bảo Garden in rồi" (`wasTold`; with "rồi nhé" it is one), "Garden keeps printing it" (`looksTold`).
- **An order that the model asks back about** ("Which one, web in shop or web in bakery?") is the model's to finish: it has their next words with the order that
  stood before them, and calls `tell` with both. Code reads of those words only whether they ask something of their own (`asksOwn` in `brain/plain.ts`): "How is the
  bakery?", "Tell me about the bakery", "And the bakery?". That is answered, the order goes to nobody, and no "yes" after it sends it.
- **What Chief is asked of itself** code says, with no model (`ITS_OWN`, there): who it is, how to use it or have it quiet, when it listens, who hears them
  and what is kept, how fast it answers, whose voice it has, and what is new on their Pro. Each says only what is so in the code: whoever changes the voice
  (`VOICE` in `model.ts`, and in the backend's `chiefRelay.ts`) changes that sentence too. "Which voice is that?" is of the film where the question before
  them, or the answer, has a voice in it, and "What's new on the Pro?" is of their agents' work: theirs is "my Pro" or "this Pro", and not "our Pro".
- **What a pause cut in the middle** ("tell Docs to") is not answered: the microphone opens with its 20 s anew, and what comes
  within 12 s is heard as one with it. That holds in the same talk and to the same line of Chief's only: another question, another talk or Chief's own answer
  to it ends the half, so "yes, but" to one question never joins what they say to the next. Whether it is half is what the model read at that pause
  (`brain/through.ts`: more likely in the middle than through), and no list of the words that a sentence may not end with: "bảo Docs đếm bốn con" had got no
  answer. With no reading, or a tap that sent it, it is all they said. An answer that they broke off ("sure. Just", "yes, but") is not lost: with nothing
  behind it for three
  seconds it is said back in one go ("Open it, yes?"), and nothing goes before their yes to that.
- **A yes with a time** ("yes, tonight", "yes, in five minutes") goes with all they said. "In five minutes", "okay, five minutes" and "yes, one
  moment" want that time first, and the question comes again after it.
- **For whom the words are** (`brain/toWhom.ts`, `isForUs` in `brain/talk.ts`). The model that holds the talk is asked of all that is heard, for one word, "chief" or "room", and how sure
  it is of it: 0.4 s. Code alone decides it of nothing but what another Chief says word for word, how loud Chief is to be (`setsLoudness`), and a stop right behind an order: an agent may be called as a thing in the kitchen is, and Chief had answered into two people's talk
  about that, three times in a row (2026-12-31). The model is told what was said last, what their agents are called, the forty that they wrote to last, what others said in the last minute, and
  that they have just touched the Pro, unless that touch was to stop Chief, and, where it is so, that nobody else was heard since the talk began: people ask Chief about dinner too, and nobody is there whom they could
  ask else. Words that call Chief by its name are for Chief whatever the model says, but where another Chief stands; what they would send is asked first. A second question goes beside a slow first one. To its odds, which count for 3 at most, are added: 3 where they say again what
  had got silence; 2 for the first words after such a touch, with nobody else heard since and not from far away; how loud the voice was against how loud theirs mostly is (`loud` of
  the exchanges that surely were theirs at this desk; a number and no sound), from their first sentence on and in full from the fifth; and what else was heard within ten minutes, so that at
  home most is for Chief, and in a full office little. Under 0.5 it is the room's: no answer, and no 20 s anew. Until it has answered nothing is said, no "Let me look that up." either.
  It has 2.5 s for that word, and 5 in a room of many: with no word in time there is silence there, but for who touched the Pro, called Chief or says it again; at home code tells by itself (`brain/room.ts`), and they get an answer.
  A yes or an order from much farther away than theirs mostly come from is said back before it sends anything, as soon as anybody else
  was heard within those ten minutes, and in a full office so is the first of somebody whose voice is not known yet. From there the
  yes to that has to say what it is to ("Yes, open it.", "Yes, Shop."), or to come louder: two sentences in a row from the next desk were one order.
  An order to an agent of theirs by its name from 9 dB and more under theirs is said back where nobody else was heard too, once five sentences of theirs are known; after their yes from there, as soft, the next ones of that talk go at once. So is one behind a question of Chief's that names another agent than it asked about; what calls Chief by its name is for Chief.
  From 8 dB and more under how loud theirs mostly are, or were as they ordered it, a voice sends, stops and answers nothing for them, whatever the judge says (`isFromFar`, `isNotThem`): a loudspeaker's "Yes." had sent "Delete them" 24 times of 24, and its "The blue one."
  went as their answer (2027-01-02). That is an answer to what Chief asked, an order, a stop and a mode, of every day too; a question is answered as ever. What is open stays open, and nothing of it is kept as theirs. They hear "You
  sound far away." and the question, or the order whole, once, and a yes from near does it. Where others were heard that is said to an everyday order or answer only. A stop from there, while an agent is at an order of this talk or got one that cannot be taken back, is never met with silence: "Stop
  Lamp?", others about or not, at most once in ten minutes, and once in ten seconds where what went cannot be taken back (`wouldStop`, `asksFarStop`). It stops nothing by itself. Where no loudness is known it is as it was. A softer voice beside their own words in one recording is never taken for theirs where it alone would send what
  cannot be taken back (`sendsForGood`); what holds something back is asked about as before. Where the Pro cannot tell the two apart and only the words of the yes are doubted ("Wait. Delete them."), what was read back is asked once more (`isYesInDoubt`).
  "You sound far away." is said once an hour over all talks (`CLOSER_MS`), as a loudspeaker that talks all day had it 18 times in 40; from then on such a voice is somebody else in the room, until a yes from near, or the same words said again from near, takes it up. Where the judge is sure
  that it is the room, only a bare yes, no, stop or pick that fits what is open has it at all. The same voice changes nothing of what Chief does by itself either: no mode, rule, "don't ask me", quiet or "later" (`setsIt`, and `nearTurn` for the model's tools); "Louder." it does. And it never stands
  between a question of Chief's and their answer: what is open stays before them behind an order or a question from there (`keepsOpen`).
  Who sits back, or moved the Pro, is 8 dB softer themselves. So a voice is far only once five sentences of theirs are known, and against the last ten (`OF_LATE`); what cannot be taken back goes by all of them from the first on. That farther place is theirs too (`place`) once an order or an
  answer from there came right behind their touch with nobody heard since, or once they said yes, from as near as ever, to "You sound far away. Shall I tell Lamp ...?". It counts for what is of every day: what cannot be taken back is asked about from there every time, and goes by a yes from near. Nothing said from so far away, learned or not, moves the near measure, and it stays known however much else is heard (`allLouds`), but for one thing: five sentences right behind a touch with nobody heard since, in two talks or more and with nothing of theirs from near in between, are of somebody who moved the Pro, and near is near to that from then on (`movesBy`). The same order said again from near right behind that question teaches it too, and nothing else: not two sentences in a row, not a yes to what had been open before, not a short word said from both places, not what only tells
  something. Who answers "You sound far away. Shall I tell Lamp ...?" from where they sit hears "Come a little closer and say yes." once (`comeCloser`), or "... and say it again." where it was no yes, and the question stands for their yes from near; a bare no from there drops an order of every day, and that is said. Of two orders from there the last is the one that is asked. No way leads to a mode, a rule or quiet from there: that is refused where it is set (`isFarVoice`, `refusesFar`), whatever is open. Whoever calls Chief by its name from there is asked each time, others about or not, and so is who touched the Pro and spoke from there, in that talk.
  One recording has one loudness, so there the words tell: to what cannot be taken back a yes counts only where it begins what they say, or where only "Hm, okay" leads up to it. "How is the map going? Delete them." sends nothing: the first of it is answered, and the question comes once more
  behind that (`aheadOfYes`).
  For the yes to what was read back since it cannot be taken back, "from farther away" begins nearer: 4 dB under how loud theirs mostly are (`FAR_FOR_GOOD`). Their own plain yes,
  as loud as always, goes in a full room too; one from below that has to say it out, "Yes, delete it.", and anything else from there hears the same question again.
  Where Chief takes a question of theirs up in what it says ("Can you keep the last one?" "Should I ask Shop to delete them, but keep the last one?"), a yes is to that.
  A bare yes or no is to whoever asked last: after a question of somebody else ("Lunch?" "Yes.") it is said back first too, however
  near the voice, and one that names what it is to ("Yes, open it.") goes at once. Chief never says the room back to it. A hum may be
  anybody's: it is a yes to "Got a minute?" alone, and what else
  was asked is asked once more in a few words.
- **They want to hear the question** (`brain/readOut.ts`): "Yes, read me Shop's question.", "OK, what is it?", "Ừ, đọc câu hỏi của Shop đi." Code reads
  it out in its own words, with no model asked: behind "Got a minute?" whatever such a yes goes on with, and later wherever they say that it is a question they want. The next they
  say is to that. Where they say it another way and nothing true is left of what the model told of it, the question itself is read
  out too; with none open they hear “I have no open question from Shop.” To an answer to what Chief itself has just asked it is not silent: what it makes nothing of
  it asks back about, in one short question. Only words for somebody else in the room get none.
- **A remark is no answer** (`saidOfIt` in `brain/heard.ts`): "Shop is the one with the signs." tells of it, and nothing goes. Behind "Got a minute?" the question is read
  out then. Before they have heard it only what says outright what they want of what it named is an answer: “The sign one, use nine.” Who chooses by place
  among options that they have not heard, "Shop. Go with the second one." (`placeChosen` in `brain/readOut.ts`), hears the question and then what they chose, "The
  second one: cloth bags. Shall I tell Shop?", never what Chief would do in its place. Nothing goes before their yes, and that is to what they chose.
- **A room of many** (`openRoom` in `brain/toWhom.ts`): where others were heard twice within eight hours, in the last seven days, whoever stands beside the person is as
  loud as they are, and no loudness tells the two apart, nor what the person says to a colleague: the model tells, and hears what others said in the last minute, four sentences at most,
  as "Why is that?" goes on with one of two talks. What the person says again is not shown to it as somebody else's. Where it is not sure of an answer, Chief does what that answer says or
  nothing: before it asks back, or says what it did not send, the judge is asked (`vague` in `brain/talk/talking.ts`), also where
  an agent's name stands in it, as that may be a word: "Yeah, a little pepper." Alone in the room nothing of this holds.
  That it is such a room outlasts a weekend and a restart: the end of a talk says so in this computer's `talk.jsonl` (`many`), with no word
  of theirs. `brain/testing/roomDay.ts` plays such days with the real model, and counts.
- **Somebody else called by name** right after Chief's question, "I deleted it, Mum, the photo's gone" (`callsSomebody` in `brain/room.ts`): the
  model is asked whom that is for, also alone in the room and as the first words after a touch, and no sign that code sees in it counts
  against its verdict. Without one nothing is sent before a yes. The name of an agent of theirs, or Chief's, is no such call.
- **Several Pros in one office**, each with its own person and its own Chief: what one Chief says aloud, the open microphone beside it hears.
  "Okay.", which each said as an order went, was sent as the yes to what the next had just asked, and two Chiefs could go on answering each
  other. So nothing that Chief keeps to say (`standby.ts`) is an answer to what it asks: it speaks as a helper to whom it helps, "I'm passing
  that on.", "I'm here if you need me.", and their own "Okay" and "Will do" stay theirs. Heard word for word, or as "I'm Chief", it is another Chief: nothing is said to it, and for eight hours
  this room is no home, where whatever may be for Chief is (`brain/room.ts` `withoutChiefs`, `toWhom.ts`). Some of it a person says too
  ("I couldn't make that out. Once more?"): that is another Chief's only where one was heard before, or next to a second such sentence. A word
  or two of it ("Noted.") may always be anybody's, and does no harm where it is heard. What stands beside theirs in one recording is taken off,
  and the rest is asked back before it sends anything. What a Chief says in words of its own has no answer in front (`withoutAnswer`), but for
  the yes or no to who asked whether something is so, where nobody else was heard near (`withYes`), and is
  told by the model like any voice of the room (`brain/testing/whomScore.ts` measures that). From much farther away than theirs nothing is sure by code
  alone any more: not what only reads as an answer, and not the first words after a tap, as who tapped stands at the Pro. Those take
  nothing from a tap: what waits is brought as after a silence, or their first words are still to come. A voice as near and as loud as
  theirs that says a bare "Yes." cannot be told from them: whose Pros stand at one desk talk to them one after the other. Two whole Chiefs,
  12 dB apart: `e2e/chiefBeside.e2e.ts`.
- **A decision is put in its own words alone**, by code (`brain/near.ts`). Where the model's answer comes near one that waits and
  nothing is before them, that one is put whole; but a plain question of theirs is answered, and never met with one they did not
  bring up. An answer that names something else as well is asked back: "No to the welcome letter?" (`brain/other.ts`).
- **The model is asked beside all that comes first** (`brain/talk/early.ts`), as one after the other they waited two seconds longer: at their
  pause, when that may be all they say, and beside the question whose words they are. Only what is answered with no tool is begun so, and
  nobody hears, sends or changes anything by it. Whether they are done, whether they spoke to Chief (above) and whether code has an answer
  of its own is found out as if it were not there; then what the model wrote is said, and what it still writes. Else it is stopped, and the
  model's next turn begins with "Nobody heard what you wrote to …", as its question stands in the conversation all the same.
- **An order for an agent that asks something on its screen waits** until that is over. "I'll pass your message to Docs once this question closes.", and the
  question comes right after it, so their next word answers that. Where it does not: "Docs has a question open. I'll pass your message along when it closes."
  "Never mind." right after that drops the order and leaves the question: "I canceled it before it reached Docs.
  Docs still needs an answer." So does "Don't send that to Docs." later on. A no, or one of the options, is for the question. Where the order waits at
  another computer they hear that nobody knows, and it is dropped there once that computer reads of it.
- **What never got to its agent** goes once more by itself, word for word, as soon as nobody speaks, and they hear nothing of it. Where
  that does not arrive either they are told once, "Your answer to Docs did not arrive. Send it again?", and it goes with their yes.
  By itself goes only what surely never got there and may the next time (`again`, `cable/chiefHeld.ts`). Where nobody knows whether it arrived that is said, and nothing is asked: "I can't tell whether Docs got your message."
  "Send it again" or a plain yes right after it sends it once more, once; "okay" does not (`saysUnknown` in `brain/speech.ts`).
  Asked first is also: what cannot be taken back; where something of theirs was for that agent since, or the next they said was a no or a wait, also while that is
  looked at; where so much was said since that nobody knows; and a word to stop. "Never mind." is to what went last: an older order, or one to another agent, is not taken back by it. The same order
  said twice, and nobody knew of either: the later one alone goes again.
- **The way it is said** (`brain/feeling.ts`). Each answer begins with a feeling in brackets, one of nine, that the voice
  plays and does not read. It is taken off where words are made and put back only as they are spoken: what is kept,
  checked, counted or sent never has one. Bad news is never cheerful. "Sent" is said in a few ways, never the same twice.
- **What may be sent** (`brain/deliver.ts`, held by `sends.spec.ts` and the review's own specs beside it). Of "can you ask Docs to close
  the page" Docs gets "Close the page.", and under it what they said, whole. A choice or an order
  that one who heard nothing of the talk can carry out. Whom an order is for is read by the talk's model and by nothing else: it holds
  the talk, and people call an agent by its work, by "him" or by half a name that was misheard. No code picks one by a name (anh Dee,
  2026-12-30). What code holds back is what no reading makes good: words that are not theirs or say
  nothing to do ("Site", a "yes" to something else), the same twice, one that does not run. An order goes at once, to one or to all of them, and is read back first only where
  nobody can take it back (`brain/effect.ts`), where whom it is for may have been heard wrong, or words of it may be missing, or where it may be no order at all. A doubt, a question, how something looks, and words nobody can follow are
  never sent, whatever the model calls. Where it had tried to send something, nothing that it states after
  that is heard; only its answer to a question of theirs is, sentence by sentence, as far as what it was told bears it out
  (`brain/borne.ts`, asked with their question, one word back). An answer that ends in a question mark ("Dark green?", "Go ahead?") may ask what that is: it is said
  back once. One that does not run gets nothing, and neither does another in its place. What ends a
  whole project ("scrap the project", "delete everything") is said back first and goes with their yes, unless the question
  before them was just that (`brain/ending.ts`).
- **An idea of Chief's own** (`brain/initiative.ts`; what thinks one up is `brain/ideas.ts`) is a decision with an `order`, of kind
  `idea`: nobody asked for it, and nobody waits.
  - Only a clear yes sends the `order` to its agent, and under it that the idea was Chief's and they said yes to it, with all they said where
    that is more than a yes. What stands behind a yes counts more than the yes: another time ("yes, but not now", "sounds good but wait") puts it off, a season until it begins, a reason
    against it ("yes, but it is too expensive") closes it, and a limit that code knows ("but only for the shop", "but ask me before it goes
    live", "tonight") goes with it. All else is asked back, whatever the model makes of it: "Do it, yes?"
    A yes that changes a part of it ("yes, five seconds instead") changes the order itself (`brain/withChange.ts`): it is read back as it is now, that alone goes with
    the next yes, and the old one goes nowhere. Where it is not clear what it has become, nothing goes and they are asked for the whole of it.
    So is a no in words that code does not know ("No, the map first."): "Leave it, yes?" A bare yes to that closes it. "Do it" to that, or one more
    no, is asked about again, and nothing goes before their yes to the idea itself.
  - "Give it to Docs instead" sends it to Docs, and "Docs could do it" is asked back: "Shall I give it to Docs?" What comes of it is told as
    with any order. The second reader calls such words a wish of their own, or the yes: both are that. Where it reads anything else in them,
    whom they named stays in the question.
  - A no, a reason against it ("we have that already") and "never mind" close it as said, with nothing sent to anybody: "I won't bring that
    one up again." "Not yet", "not today" and "tomorrow" put it off, and "just a moment" is one. What is none of these ("no, the page order
    first") is the model's.
  - It blocks nothing: to all that looks at an agent, weighs what is typed or written, picks or counts, there is none (`decisions.all()`
    has none, `decisions.ideas()` has them). No look can open one.
  - It comes last: under all that an agent waits for in DECISIONS, never amber, and in no "three things need you". Where nothing else waits
    Chief asks for a minute for it, once, and once more as they come back where nobody had answered. In a talk it comes when nothing else
    waits, one in a talk, and never behind what just went to an agent: "And I had an idea. …" After that it lies in DECISIONS.
  - "Any ideas?" puts the open one, else the next that was checked, else "Nothing good enough yet. Let me think, I'll come to you when I have one." Where the last
    round is too short a while ago it says when: "I'll think again in 12 minutes, and come to you when I have one." That they asked is kept with
    the talk (`wished`), so the Chief that thinks begins with it wherever they said it, and so does one that comes to think only after that,
    for two hours. With an agent's question before them, "what would you suggest?" is of that.
- **A talk that is over** has no question before them, on no computer: a yes in the next one is to nothing, and what was asked
  last is put to them again.
- **They come first** (`brain/reason.ts`). What they wait for stands in no line: what came of their order, and "Is the demo ready?", are asked of the model also while they talk. The looks go on beside it, and Think's own session
  waits: the turn it is in is stopped, and it is told the same again once the talk is over. Where one model answers both, all of it waits: the first word took 4.7 s with
  looks on the same model, 0.5 s without ("While they talk", below).
- **Names** (`brain/names.ts`). Each agent has one name to say, made in code: its title with no path, host, date or id, four
  words at most, and two of one name told apart by their computer, app or project
  ("Docs in iTerm"; where any agent is in another app, the model is told of each in which it is). An order to a name that two have, said once,
  goes to one, the report says which, and nothing is asked for the other. "No, the other one.", "Wrong one." or "No, the one in Cursor."
  right behind it is the way back: the other gets those very words, and the first is told "Please stop that: it was not meant for you." What the person said is matched to it by
  letters and by sound, as a transcriber knows no names. That tells whom they ask about, and what is before them; whom an order is for the model
  reads by itself.
  One that runs goes before every closed one of its name, wherever a name is looked up (`mentioned`, `findAgent`): "Ask Garden to …" is of the
  Garden that runs, however many Gardens were closed before. A closed one is meant only where they say so: "the old Garden", "the closed Garden", "Garden cũ".
  By its sound alone a word is a name only where somebody is told or asked something ("tell goat to wait", of one called Kite), or does what
  only somebody does ("what is time doing?"). Elsewhere it has to be written nearly so: "Is the goat fed?" is of a goat.
  Where its very name is said, a word that only comes near it is not it: in "Bakery, pay the baker." the baker is somebody. And behind a "the", with a small letter,
  the name itself is a thing where that agent is named by itself too: "Docs, send the docs to Dana. Shop, buy the bell." has two orders.
- **Bringing a decision** needs no model: Think writes what Chief will say (`spoken`) as it opens one, so a tap is answered
  in the time speech takes.
- **Tools.** An MCP server in Chief's process on 127.0.0.1 behind a token made at each start: the only way either session
  reads, writes or sends. Neither has a shell, files or the web.

What reasoning is worth, on 99 real moments labelled by hand (2026-12-29):

| | Caught, of 44 | Brought for nothing, of 55 |
|---|---|---|
| One call, no reasoning | 33 | 2 |
| One reasoned call | 41 | 8 |
| Three reasoned, all agree | 37 | 4 |
| Three reasoned, at least one | 43 | 12 |

| Tool | Think | Talk | Ideas |
|---|---|---|---|
| `read_agent`, `search` | yes | yes | yes |
| `look_back` ([what left the page](#what-left-the-page)) | | yes | yes |
| `write_page`, `open_decision`, `close_decision`, `set_outcome` | yes | | |
| `decide` (records the call and sends it), `tell`, `later`, `quiet`, `remember` | | yes | |

All three run on a configuration folder of Chief's own, so the person's Claude Code settings, plugins and history are
neither read nor changed. Think's is a fresh one for each round, as a conversation that is held over 30 s is read anew by the model's server and paid for whole;
Ideas' is replaced once it holds 150,000 tokens, Talk's at 30,000; the page carries over. Talk's is never replaced in the middle of a talk, where a new one would be
slow to its first word: past 30,000 it is replaced as the talk is over, or at the next turn out of a talk. Within a talk a short one is made ready beside it from
15,000 on (`ahead` in `session.ts`): behind an answer, while nobody is being answered, no order is on its way, and no read-back, offer or question waits for their word. It is told the page, the lists,
what they told Chief today and the last sixteen exchanges word for word, writes one word, and takes over at once. Where they ask something before that, or something waits for their word by then, it is let
go and the long one goes on. The next is made no sooner than a minute later. A failure or a
conversation too long for the model replaces it at once.

Talk's size was measured on 2026-12-30, in six talks of 119 turns, one in English and one in Vietnamese at each size:

| It holds | First word, half and nine of ten within | Tokens a request, cached and not | Replaced |
|---|---|---|---|
| 10,000 | 0.63 and 1.7 s, 0.80 and 1.8 s | 7,130 and 1,080, 5,403 and 2,464 | 11 times, 4 times |
| 20,000 | 0.83 and 2.0 s, 0.83 and 3.2 s | 6,366 and 4,144, 5,928 and 4,242 | 3 times, once |
| 30,000 | 0.72 and 1.0 s, 0.68 and 1.1 s | 13,720 and 824, 9,541 and 3,883 | twice, never |

By what the conversation held, the first word came as fast at 25,000 to 30,000 tokens as at 5,000 to 10,000: 0.72 and 0.71 s. A new
conversation has 4,500 to 6,300 tokens to read that nobody has cached.

Talk keeps its earlier messages word for word. Changes to the page or to the choices that wait come with the next turn.
When the model reports counts, the trace and log give each turn’s cache hits, misses and written tokens separately. Misses
include tokens used to create a cache entry. A turn with tools counts each request once. The size held by the conversation
comes from the latest request, with the existing estimate when the model gives no count.

A spoken mode change takes effect when Chief can tell the person meant it. If it cannot tell, it stays silent and
keeps the current mode. A later yes cannot change it.

## Watching it

`harness chief watch` opens a page that shows Chief's brain at work, live and back seven days: every step whole, in the
order it happened, and each decision from the message it came from to what came of it. What went into the model, what it
thought, what it wrote, and what code did with that are four different things on it, and nothing is summed up by a model.
The person marks a step right or wrong; Chief is tested and trained on the marks.

A fresh account keeps no steps. Opening `harness chief watch` starts the log and records the look in
`settings.jsonl` on the person's computers. An open page renews that time on its existing heartbeat.
After seven days without a look, each computer stops writing and deletes its log when it starts or reaches
the next day file. An offline computer checks on its return. The steps they marked stay in `marks.jsonl`.
`harness chief forget` deletes all of it.

- **Steps** (`Step` in `cli/src/chief/types.ts`) are written by the part that takes them, through `Trace`: Think its
  messages, looks, turns, page and what it opens; Talk what it heard, answered, said and sent. Writing one makes nothing
  of Chief's slower, and a disk that is full stops nothing. A step that takes time is there from its start, with what went
  in, and what comes of it is added under the same id: a look is watched while it is taken.
- **What is shown is events** (`events.ts`), the newest first: one thing that came in, what Chief thought, and what it did, in
  words with no id and no name of a part. A step belongs to the event of what it came `from`; an agent that stopped, the
  person's words, a touch, a talk Chief began and news of several agents each begin one. Their answer to a decision is an
  event of its own that names the one it answers.
- **A thought is seen as it is written** (`live.ts`): the page's side opens a door on 127.0.0.1 and leaves its port and key in
  `watching/` while a page is open; Chief looks there as it asks the model, and tells the last 600 letters four times a second
  at most, in memory alone, once each has shown that it has the key. With nobody watching it asks the model as ever.
- **Right after a talk** the page's top names it for two minutes, `You talked with Chief at 13:20: 4 turns, 2 sent.`, and a click goes to
  its rows. Each turn says where the person's wait went, as a bar and in words, `2.7 s: heard 0.3 s · thought 2.1 s · voice 0.3 s`:
  `thought` is all from their words made out to its first word. A part that took more than twice the middle of their last 50 answers,
  and 0.3 s more, is red and says `slower than usual`.
- **When the model is slow** the page says so at its top, and Chief's log once as it begins and as it ends (`pace.ts`): the last ten
  calls, letter for letter, take 2.5 times the middle of that kind of call that day. It says that the model does not answer once
  three calls of two steps in a row had none, all within a quarter of an hour. With nothing asked for that long it says neither,
  as nobody knows. What was slow is no part of what is usual.
- **While Chief looks back** ([Learning](#learning)) one plain line there says how far: "Looking back: 1,040 answers read".
- **The page is one stream** in three columns: what came in, what it thought, what it did. All that matters of an event stands on
  its row, with no click. One that reached the person has a colour at its side and its word: each vote with its reason, the
  options with the one Chief would pick and why, and Right and Wrong. One with nothing for them is small, with its whole words and
  reason. What runs now stands on top, with the words as they are written, and goes to its time's place as it ends. A click opens
  an event in place, with all that was given, thought and written.
- **What waits for the person** is one strip under the page's top: each question, whose it is and for how long. One that was put off
  is not in it.
- **A talk is one block.** A `conversation` step is there from its start (`began`, and why in `code`) and is added to at its
  end (`ended`, `ms`); every step in it names it as `talk`. For a decision that came while the person was there and began no
  talk, a `held` step says why in one line.
- **The list as the Pro has it** is `list.json` (`ChiefList`), in its order, each row with why it stands there.
- **Where the time went**, from the end of the person's words to Chief's first: `spent` on what was heard and said, `waited` and
  `first` on each time the model was asked. A `heard` step is there from the moment the microphone opens.
- **The page** is served by the command itself on 127.0.0.1, at an address only it knows, until it ends: the same one
  each time (`watch.json`), so a tab left open goes on by itself, and a second command opens the page of the first. It refuses every
  other host and site, and loads nothing from outside. Chief's process has no port for it and does not know whether anyone
  watches: it writes `running.json`, and the command looks at the files' sizes four times a second while the page is open.
- **Why not.** For each agent, code says from the last look at it why it was not brought, in one line.
- **From another computer** of the person's the same command finds the one whose Chief thinks and asks it, in the request
  their notices take (`notice_post` with `{"chief":{"watch":…}}`) over the paired relay of the `harness` verbs, sealed. Its
  devices process answers, reads the files while it is asked, and lets them go a minute after. What agents wrote is on no
  server, and is kept on no computer it was not on.
- **What went wrong.** Of what the person marks wrong they say which of five it was: misheard, not told, thought wrong, held by a
  rule, or too late. The mark keeps it with the step (`marks.jsonl`).
- **How well Chief knows them** stands above the marks, by code from every line of `decisions.jsonl` (`known.ts`): in how many
  of their calls Chief would have chosen as they did, in how many of the last ten, the three kinds with most calls, and the
  last five where it would have chosen otherwise, each a click to what brought it. Under ten calls it says only that they are
  too few. It is the number that may one day let Chief decide a kind by itself, so nothing in it flatters:
  - A pick is the one that stood in the log before anything of their answer did. One written with that answer or after it is
    never counted, whichever computer wrote it.
  - What waits, was put off or was withdrawn is no call. An answer in words of their own is neither right nor wrong, and the
    page says how many there are. One answer is one call, however many agents it goes to and however often it is sent.
  - Calls from before Chief stand apart: it picked for those afterwards, or not at all.
  - It cannot see whether they had asked for Chief's pick before they chose: the log does not say.

## Counting it

Whether Chief is good enough is counted on the person's own computer (`harness chief counts day|week`, `counts.ts`): numbers
and fixed words only, which they may pass on. Three of them need the person:

- **Every send to an agent** is counted from `talk.jsonl` (`sends.ts`). The count flags a possible mishearing,
  an answer to a different question, words the person did not say or hear, other people in the room,
  an immediate correction or uncertain delivery. Previous marks in `marks.jsonl` still count.
  The number of wrong sends stays unknown while a doubtful send has no mark.
- **They didn't have to check**: an agent they opened in a Harness window for two seconds or more, typed nothing in and answered
  nothing on, is a time they looked for themselves (`opened.ts`). One that Chief wrote to meanwhile counts as unknown, and an
  agent opened outside Harness is not seen.
- **The longest wait**: how long an agent's question waited while they were there, until Chief told of it, they answered, or it
  needed no answer any more; beside how often Chief began a talk, it says whether Chief finds the right moments.

## Design: what is stored

In `<data folder>/chief/<account>/`, a 0700 folder of 0600 files. What Chief remembers (decisions, talk, rules, the page) is on
each of the person's computers ([One Chief, every computer](#one-chief-every-computer)); the rest is on the one it runs on.

| Record | Made | Size | Removed |
|---|---|---|---|
| `events/<machine>/<agent>.jsonl`: each message, with its number and time | as an agent or the person writes; written anew where a prompt turns out to be a program's | about 7 MB a day for 50 busy agents | 30 days, and the oldest first past 1 GB; an agent's file when the agent is purged |
| `state.json`: computers and agents, no model involved | on each change | under 100 KB | replaced |
| `page.json`: what matters now, a time on every line; of each project what is said aloud, when it was last written and which agents it is of; how far each agent was read. All in one write | by Think | 8 KB of lines, 16 KB with what is said aloud; 40 bytes an agent | replaced; a line after three days |
| `read.json`: the last message of each agent that Think was told, and the agents of each project on the page | after each time | under 100 KB | replaced |
| `looks.json`: what the three looks made of each agent's last messages | as they land, every two seconds at most | about 3 KB an agent | after a day, or as the agent is purged |
| `ideas.json`: when Chief last thought for itself, and when it last did so unasked, three ideas that are ready at most, those that are still to be held, and forty it dropped, each with why | before each round, and with what comes of it | under 40 KB | replaced; a dropped one after seven days |
| `journal.jsonl`: each line that left the page, as it stood there, with its project and the time of its fact ([What left the page](#what-left-the-page)) | as Think writes the page | about 300 bytes each; how many a week is not measured yet | a year, and the oldest first past 64 MB; of each computer's last line its number stays |
| `rules.jsonl`: how the person wants things done, in their words, a line each time one is kept or dropped | when they say so | 200 bytes each | kept: the newest word on a rule stands |
| `rules.md`: the rules that hold, for the person to read and change; `rules.was`: how Chief wrote it last | with each | 8 KB | replaced |
| `settings.jsonl`: each Pro's loudness, by a digest of its mac, the mode and the last look at the log | as they ask for another, or watch | 120 bytes each | kept |
| `quiet.jsonl`: until when Chief is to be quiet, a line each time they say so | as they do | 100 bytes each | 30 days; the last line of each computer is kept |
| `decisions.jsonl`: each decision, the pick, the person's call and what came of it | as it opens, is made and ends; and those they made before Chief was there, once, 1,000 at most, `imported` | about 3.5 KB each, 1.5 KB from before | kept: Chief learns from it. `harness chief forget` |
| `past.json`: how far back Chief looked on each computer, and at how many answers | as it goes, once ([how](decision-model.md#how-it-builds-itself)) | 1 KB | kept: it says that it is done |
| `talk.jsonl`: what was said, both ways; where Chief broke in, where their last words were (an agent and a message's number), and the moment (`moment`: seven numbers of how busy they were, on their own computers and read by nobody but `brain/moment.ts`); of what went to an agent its first line | each turn of talk | 1 KB a turn | 30 days; of each computer's last line its number stays, with no words |
| `told-chief.json`: how far this computer's talk was told to Think, by its letters | after each round that took it | under 1 KB | replaced |
| `steps/<day>.jsonl`, past 50 MB `<day>.1.jsonl` and on: each step of the brain, whole ([Watching it](#watching-it)) | as it is taken, once somebody has watched | about 100 MB a busy day | 7 days, and the oldest first past 500 MB. The log ends after 7 days without a look |
| `marks.jsonl`: the steps the person marked right or wrong, and why, each with the step itself; and earlier marks on sends (`send:<id>`, [Counting it](#counting-it)) | when they do | about 20 KB each; 100 bytes a send | kept, with `decisions.jsonl` |
| `opened/<day>.jsonl`, 0700 and 0600: which agent they opened in a Harness window, when, how long, and whether they typed or answered there; whether they were there ([Counting it](#counting-it)). No word, and on this computer alone | as they go to an agent and leave it, and as they come and go | 100 bytes a line | 30 days; it goes with the folder on forget |
| `watch.json`: the port and the secret of the page of `harness chief watch`, on the computer it is watched from | the first time it is watched | 60 bytes | when its port stays another program's |
| `list.json`: DECISIONS as the Pro shows it, in its order | each time it is sent | under 20 KB | replaced |
| `watching/`: a port and a key for each page that is open | while it is open | 100 bytes | as it closes; one that was left, by Chief |
| `running.json`: that Chief runs, since when, and what it waits for | as it starts and is ready | 100 bytes | as it ends |
| `pace.json`: how long each of the model's last calls took, 200 of a kind, and whether it is slow; no word of any | once a minute at most, and as it begins or ends | under 150 KB | replaced; calls after a day |
| `book.json`: this folder's letters, and what is forgotten ([Forgetting](#forgetting)) | with the folder, and as the person says so | under 1 KB | kept: it says what is never taken back |
| `share.json`: how far a Chief on another computer has thought | as that says so | 50 bytes | replaced |
| `own-model.json`: the person's own model of each mind, its address, name and key, and which computer set it last ([Your own model](#your-own-model)) | as they set it, at any computer of theirs | under 2 KB | until they set it again; it stays through forget |
| `own-model-state.json`: how each mind's own model did at its last call on this computer, `down` or `key` ([Your own model](#your-own-model)) | as that changes, and emptied as Chief starts | under 100 bytes | replaced |
| `run.lock`: whose the folder is, for as long as Chief runs; `book.lock`: one write at a time | by whoever has it | 200 bytes | as it is let go |
| `claude/`: the three minds' own files, and their home: Claude Code writes nothing in the person's | by Claude Code | 100 MB | 7 days |
| `engine/<version>/`: Chief's own Claude Code ([its program](#its-own-program)); `engine/package.tgz`: the archive, until it is unpacked, and `engine/<version>.part` until all of it is there | the first time a Pro is on this computer, or on another while this one thinks, and with a release that names a newer one | 350 MB; the archive 160 MB | the version before it until the new one has answered and nothing runs on the old |

Beside it, in `<data folder>/chief-voice/`, a 0700 folder of 0600 files, is the sound of the few sentences Chief says with no voice
service ([Behind the sign-in](#behind-the-sign-in)): none of the person's words, 250 KB each at most, made anew once a week. One
whose words are others goes as the new ones are made. That the day's allowance is used up is one of them, as the voice may be used up as well: with the hour at which midnight UTC falls
here and without one, and each with "That is not sent." before it. Where its sound was never made, "I can't think right now. I'll tell you once I'm back." is heard in its place.

What leaves the computer, where it goes and how long it is kept: [Behind the sign-in](#behind-the-sign-in). A release needs
the person told so before Chief first reads.

Limits: 1,000 agents, 49 open decisions, 8 reads at once, 60,000 tokens a batch, 16 s of speech.

## One Chief, every computer

The person has one Chief, whichever computer their Pro is plugged into (AGENTS.md, standard 14). What it remembers is on
each of their own computers that is on. What agents wrote is not copied: every computer reads that itself.

**What is copied, and who wins**

| What | How two copies join |
|---|---|
| `decisions.jsonl` | Every line of every computer. Of one decision's lines, what the person said to Chief stands; with none, the newest. |
| `talk.jsonl` | Every line, by its time. The newest says what the talk stands on, or that it is over, and there whether others spoke in it (`many`), never what. A line may tell only what came of words that were held (`landed`). One where they asked for an idea and there was none says so (`wished`): the Chief that thinks comes with one. |
| `rules.jsonl`: a line each time a rule is kept or dropped | Every line. The newest word on a rule stands. `rules.md` is written from it, and what the person changed there by hand is taken up. |
| `settings.jsonl`: how loud each Pro speaks, and the last look at the log ([Watching it](#watching-it)), and the mode | Every line. The newest stands: for the Pro it is about, wherever that is plugged in, and for the log at every computer. |
| `quiet.jsonl`: until when they told Chief to be quiet. One of a hold, from before 2026-12-31 or an older Harness, counts for nothing | Every line, sent at once. The newest by its count `q` stands, never by a clock: each is one more than the highest its computer held, ties by `on`. Only `until` is a time. |
| `page.json` | Project by project, also at a Chief that thinks (`shared/pages.ts`): the form that was written with the other in sight. Two that were written apart stand there both, the newest line first, until Think writes that project as one, which it is asked for at once. A project taken off is off, unless it was written meanwhile. Of each agent the further of the two marks: the lines that were made of it came along. |

- **A line is known by where it was written:** `on`, eight letters made with the folder that name no computer; `n`, 1, 2, 3
  there; `w`, when, never before the line it changes. A computer says how far it has each `on` and is given what comes after,
  in order, so a line sent twice is one. A decision's id ends in its computer's letters, `d142-k3f`: no two share one.
- **A message's number is each computer's own**, as each counts what it read. So a decision says which message it `saw` by
  its time and a digest of its words, and every computer finds it in what it read itself. A Chief that rests shows it before
  that, as the one that thinks has read it; one that thinks, once it has read that agent itself.

**How it travels.** From devices process to devices process, sealed end to end, in the request their notices already take
between the account's computers (`notice_post`, here with `{"chief":…}`). The core routes that by its name and reads nothing
of it, so nothing is new there. It is taken only from another computer of the account that is pinned here: never a shared
one, a guest or a phone. The relay passes it on and keeps nothing.

**When.** Within half a second of a line; as a Pro says hello, before Chief is up; as a computer comes back; and every ten
minutes, for what was missed. One that is on and does not answer is asked again after a second, then after twice as long
each time, up to a minute: it may be starting, or back before the relay has noticed. Every computer that is on takes a copy,
with a Pro or without: the one they sit down at next knows it all, also when the last one is closed by then. On one that has
no device this starts the devices process, about 30 MB. A Chief that starts shows what it has at once, and thinks once it has
heard every computer that is on, 10 s at most. What a computer says has its own time on it: an answer that was still on its way
while that computer told more of itself does not take that back, as where two start together.

**One thinks.** Every Chief reads the agents. One looks and thinks: the one whose Pro came last. The others rest, with Think's
session closed: they show its decisions, talk with the person and take their answers, and it hears of those as of its own. It
alone writes down what became of a decision; a light is right before that, from what each computer reads. It says it is there
every 30 s; silent for 90 s, or out of reach for ten, it is over, and the next one thinks, from where it had thought to: no
agent is looked at twice for what was said before. A computer that slept hears the others before it thinks again.

**One list.** Every Pro shows the same rows in the same order. Each computer makes them itself, from what the lines of the
decisions say and nothing that only one process remembers: the topic, what presses and until when are in the line. So one
that opens, is decided or is put off on one computer is so on the other's Pro half a second later, also before that has read
what it is about: the Chief that thinks has.

**Where they are.** They were last at the computer whose Pro they touched or spoke to, which they unlocked, or where they
went to an agent in Harness's window. Each move to another computer has a number, one more than any known, and is told at
once to every computer where Chief is at work: the greatest is where they are, and no two clocks are compared. A computer
that slept or was cut off is where they are again with the first thing they do there, as each says how long ago the last
was. Chief begins a talk there and nowhere else, on the Pro that was touched last if there are several; with that one
asleep, nowhere. Before any move is known it is where a Pro came last.

**One talk.** A tap on the light, or on a row, of another Pro takes the talk over. Here it ends in that moment
(`chief.over`, 30 ms after the tap), and what is on its way to an agent still arrives. There they lead, as after every
tap: a yes is to what was asked here, the next that they had picked comes by itself, and when they say nothing Chief says
again what the talk stood on.

That is in its last line: what was just put to them, and what they picked that is still to come. The computer that loses
the talk gives it at once, so it is there 50 ms after the tap, before they have said a word, and a Chief that starts again
has it too. Each line is written after those it follows, whatever the clock there says, so the last is known: by clocks
alone a yes went to the question before it.

When Chief last began a talk, what became of each decision that was put to them, and until when they want none is read from the
lines too: once in ten minutes is once on all of them. What a talk holds back, it holds back on every computer.

**While they talk** the looks go on, and so do the checks: whether a question still waits, whether something covers it, what came of an
order. The talk is on a model of its own, and with three looks beside it its first word is as soon as without (0.4 to 0.6 s, and 0.7 to
0.8, 31 Dec). Only saying it waits for a pause. Held until the talk is over are Think's own round, which writes the page, and what
nobody waits for (`last`). All of it waits where the looks' model has to answer them: for as long as it answers in the place of the
talk's own (door.ts), or all the time where both are one model (`holdLooks`, reason.ts). Until then a question that was asked while
they talked was looked at once the talk was over, up to 412 s later, and one answered at the keyboard was read out to them.

**Never twice.** The computer that an agent is on takes each answer to it, from any Pro, one after the other
([A yes is for one question](#a-yes-is-for-one-question)): of two at the same moment the first goes, and the other tells the person that it
is answered. The other Chiefs at work are told as the words go, so that it leaves their light; nothing waits for them.

### A yes is for one question

An answer goes to the question it was given to, or nowhere. It never goes into another one, and never as a new prompt.

- **What it is held to** (`about`, `chief/shared/saw.ts`): the agent's conversation as it asked, the question by its words, one on a screen
  by its id and what stood there, and the newest messages Chief had read as it put the question to them: what comes between that and their
  answer they have not heard. Words are told by a digest. An order is to no question and has none.
  What the agent wrote after that and that asks for nothing ("Done: the logo is in.", of another question they had just answered; "Got it, I wait
  for your pick.") counts as known, by code (`knownUntil` in `brain/deliver.ts`): their answer goes, the first time they give it. Anything else it
  asks for holds the answer back. So does what they typed there themselves, and any word at all before what cannot be taken back, until that was
  read and the question found to wait still (`Decision.still`).
- **More than one of one agent** (`brain/whichOpen.ts`): "both of Shop's questions" reads each of them, as many as fit, "First, … Second, …", and says of
  what the rest is; the model's own answer that tells all of them stands as it is, and one that it leaves out is named behind it. "The second option"
  behind that is asked: it may be of either, or be the second question. It goes at once only where one was read alone, as they had asked for one.
- **To whom** (`brain/spokenTo.ts`, held in `brain/deliver.ts` for every way there, by code and by the model's tool): the names in what they just said are
  held against whom it would go to, and nothing of how they say it, as that list never ends. They name an agent and not that one: nothing goes, and Chief
  asks with both, "Which one, Shop or Docs?". Of several that they name it is as the model has it, and what is said behind it tells whom it went to. "Tell
  it to update the docs" is for whom the talk is about (`brain/matter.ts`), and the name in it is a word of the order. "Everybody", "the others" and "both"
  are none of this: they are for all of those. A name in a limit ("yes, when Shop is done") or in a question behind it is not whom it is for. A no, or
  "never mind", sends no order, and a question that is asked again is no yes.
- **To what Chief asked last:** a bare yes, or a no, answers a question only while the talk is about that: Chief's last word was the question, or what was
  said since is of its agent. Where Chief has just asked something else, "Another one?", a yes is to that, whatever stands behind it ("yes, read it"), and
  praise behind a plain answer is no yes. Behind anything else nothing goes and the question is put once more; the yes to that goes. What Chief had offered is over with
  the next other thing that is said, also where Chief says nothing to it. "Hm" and "let me think" leave it standing.
  So does what others say who speak from further away than the person, and are judged to speak with each other (`leavesNobody` in `brain/talk.ts`).
  Where the last of it is a question, a bare yes may be the answer to that, and what was offered is asked once more.
  Who answers another from there, "Yes, and the key is on the hook.", is not for Chief whatever the judge makes of it: nothing is said, and the person's yes behind it still counts
  (`answersFromAfar`). What names Chief or an agent, or is of what Chief had asked, is for Chief from wherever it is said.
  All this is for a yes and a bare answer. "Tell Shop to use squares for the guest passes" names the agent and what it is told: it goes at once, whatever came in
  between, also where Chief had not put that question to them, and though they had said "not yet" before.
- **What changes an order belongs to that order** (`ofOrder` in `brain/talk/byCode.ts`): "Tell Docs to list the shops." "Actually, make it all of them.", with a question of Shop's open.
  Once an order has gone, only what is of the open question answers it: a word of it that the order does not have, its agent's name, or one of its options by its place ("the second one").
  All else is the model's, which knows of both: it goes to Docs at once, and they hear so. Chief asks, "Shall I tell Docs: make it all of them?", behind an order that cannot be taken back, and where the model took it for an answer. "Not right now." may put off the one or the other: nothing goes, and they are asked which, or hear what was put off. Where the question has been put to them again since, it is what they answer.
- **After a bare no, a bare yes sends nothing** (`turnsDown` in `brain/whichOpen.ts`): "Thôi.", "No thanks.", "Never mind.", "Not now.", "Leave it." right behind a
  question take it out of reach of "yes", also where the no met silence. Asking it again, or an answer in full, brings it back. And such a no chooses only the no,
  whatever a reader makes of it.
- **What is said behind it** (`wentSaid` in `brain/speech.ts`): whom, and what: "Told Shop: use navy." All of it, up to fifteen words (25 in Vietnamese, where a word is
  written in two). Of a longer one what is beside the matter is left out, a "please" or why they want it, and never the thing, the time or the place; past some
  thirty only whole parts are said, and that all of it went. So a wrong one is heard, and can be taken back. A busy agent's says when: "Shop is busy, and
  gets it when it finishes: use navy."
- **An order in the form of a question or a wish** (`wantsOf` in `brain/could.ts`): "Can Garden come up with a name for it?" goes to Garden as "Come up with a name for
  it.", "I'd rather Shop wrote it" as "I'd rather you wrote it.", once the judge of orders has said that it is one. "Can Garden read Spanish?" is a question.
- **What is asked back names both** (`saidBackTo` in `brain/speech.ts`): what the answer is for, and whom it goes to: "Navy for the night train cover, to Shop?"
- **Nothing sounds as if it had gone before it has** (`soundsGone` in `brain/talk/says.ts`): where Chief's own question to send is open and the model says "Docs it
  is: a lunch invitation.", they hear "Shall I send it to Docs?" in its place, and a yes to that sends it. The second time it is "Nothing went to Docs yet." "The dice it is.", "Going with the dice." and "Okay, the dice." (`settlesOn` in `brain/trueWords.ts`) are never said while nothing went: they are asked whether to tell the agent.
  "Shall I send it again?" is asked only of what went before, or where they say "again" themselves (`withoutAgain`).
- **A question that has its answer** is not read out as if it waited, for an hour: "Bakery has your answer: oat cookies."
- **Where it is held to it:** on the agent's own computer, right before a key is typed (`cable/chiefAnswer.ts`), with its agents, its
  conversation and its screen read again there. That computer needs no Pro, no dial and no open window: its devices process starts as the
  first one comes.
- **Open:** it is typed. The same question drawn again, by a window made larger or under a new id, is the same one.
- **Changed**, when the agent has asked something else or finished with other words since; **closed**, when they answered
  at the keyboard, it went on, or its conversation is another; **answered**, when an answer of theirs went in before. Nothing is typed, and
  the person hears which: *"Shop's question changed. I didn't send your answer."*
- **Not known which question it is:** a line of an older Chief says neither the conversation nor what stood on the screen. A yes to it sends
  nothing, and it is asked again; the yes to that goes only where the message that asked, or that very question, still stands. What was read
  back ("Shall I delete the old photos?") is held to the question as they first heard it.
- **In another app** (iTerm): an agent that waits for the person there takes nothing from Chief, no answer and no order, as its
  question cannot be read or answered from here: *"Docs in iTerm needs you. Open it to answer."* A yes to that sends nothing: *"It is in iTerm."* An order for it: *"Nothing sent."* before
  that, and nobody asks whether to send it again. One that is at rest or at work there gets what they say like any other.
  Where no way leads there (its app takes no typed words), or nobody tells that it is at rest, Chief says so at once and asks nothing:
  *"Nothing sent. I can't reach Docs in iTerm, so tell it there."* So it is, before anything is tried, for one that only its engine's list of talks tells of (OpenCode, Kilo, Pi, Hermes, OpenClaw): *"I can't reach Pages in OpenCode, so tell it there."* Words are never typed on a guess: a dialog open there would take them
  as its answer. An app that sees for itself that its agent rests, as herdr does, is tried first. Where another agent got the same order,
  it is *"Not sent to Docs."* in place of *"Nothing sent."*
  A Codex there is closed with its window (`/exit`, the terminal shut, another begun in its place), though Codex runs every conversation in
  one process that lives on: by the windows in its folder at once, and by which conversations that process holds open within three
  minutes; which of two it was, where neither says yet, is the one they wrote to longest ago. Nothing is sent to it then, and "Tell Docs"
  is the one that is open.
- **Not known:** each send has an id, noted on disk before the first key. An answer that is lost on the way is asked for again by that id,
  40 s in all, and typed no second time. What nobody knows then is said so (*"I can't tell whether Shop got your answer."*), and its question
  stays with them until its agent goes on; said once more, it goes when its agent has rested half a minute without it. With no room to note
  one, it is not sent.
- **Between two computers** the other is asked first whether it is there, 12 s at most: *"Studio cannot be reached now."* is said only while
  nothing went. Then it goes as `notice_post` does, sealed, and only between the person's own (`noticeSender`). To a computer whose Harness
  knows nothing of Chief they go once as a dial's words do (`chiefSend.ts` `plain`), which tells nothing back: so its agent's screen is looked at before, and
  nothing goes into a permission, over a draft, or to a question they had not heard; and they are there once they stand in its conversation, or its question is gone.
- **Kept:** `chief-answers.json` on the agent's computer, 24 hours and 200 sends at most: ids and digests, no word of the person's or of an
  agent's. A short message can be guessed from its digest, so it stays between their own computers and out of every log.
  [Forgetting](#forgetting) empties it on each of them.

**Offline**

- *Another computer is off:* it is given what it lacks when it is back, by any computer where Chief runs.
- *The one they left is off, and this one never had a copy:* Chief starts from the agents' last day, and joins what they
  decided when that computer is on.
- *The one they left goes off in a talk:* it is over there, and what it stood on is here.
- *Two Pros on computers that cannot reach each other:* each Chief thinks, begins talks and answers. Joined again, both
  logs are kept whole. Of two open decisions on one message the older stays, and its agent has one answer, the first that reached it.

**The design check** ([rules](../../../docs/feature-design-rules.md)):

1. Growth: a decision is about 3.5 KB over its life, so 50 a day are 62 MB a year, a ninth of that as it travels, and 32 MB
   in Chief's memory; kept, as Chief learns from them. Talk 30 days; what left the page a year, 64 MB at most; rules a few hundred
   lines; the page one copy. A purged agent's decisions stay.
2. Concurrency: every file but the page only grows, and a line is written whole. A computer's own lines are written by its
   Chief, the others' by its devices process, one write at a time (`book.lock`). A file is written anew only for talk past
   30 days, for the journal past its year or its size, which is once a week (56 MB in half a second, 2026-12-30), and to forget.
3. Read cost: what comes after what the other has, found by a mark each megabyte. A line is one small request and its
   answer, and is on the other computer 0.4 s after it was written. A move, and a talk that begins or ends, is one of 100
   bytes to each computer where Chief is at work, and so is one each 30 s while they touch a Pro. A year of decisions goes
   to a new computer in 80 requests, 7 s at 60 ms a trip and 2 s of one core for both; Chief opens it in 0.2 s (measured
   2026-12-29).
4. Scale: 16 computers, as notices have. A line of 64 KB. A request of 160 KB packed, as the relay takes 256 KB from a
   computer, sealed. The log says how many lines came from another computer.
5. Compatibility: a Harness from before this refuses the request, and is asked again when it is next back. A Chief of before the
   journal is given none of it. A line is kept
   and passed on as it came, with what a newer Chief wrote in it.
6. Migration and rollback: none. A Chief from before reads the file as it did, by the last line of an id.
7. Audience: the account's own computers, asked at each request (`noticeSender`). [Forgetting](#forgetting) reaches each copy.
8. Identity: each computer's own, as its notices. Another account signed in has another folder.
9. Failure: Chief works on alone, and the log says once that a computer could not be reached. Words for an agent wait for
   the computer that it is on, and for no other. A move that was not heard is told again within 30 s, and a talk taken over by
   a computer that cannot be heard ends here by its own 20 s.
10. Platforms: macOS, Linux and Windows the same; no test has run two Windows computers yet.

**To know**

- A computer that is not linked with the others has a Chief of its own.
- Where a Pro was once, Chief goes on at rest after it is moved: it reads the agents and is ready to talk, and thinks nothing.
- All of this was tried between daemons over the tests' own relay, and over no real one.

## What left the page

A line leaves the page after three days, for want of room, as Think writes its project anew, or as its project is taken off.
What is broken or waits for the person stays until Think settles it. When the page fills up, completed work leaves first.
Code keeps each line in `journal.jsonl`, as it stood there, before the page is written (`shared/book.ts`): no model writes it or shortens
it. One that says the same with another time has not left. Where another computer's page takes the place of this one's, what stood
here alone is kept too.

It joins with the other computers' as decisions do, after all else. During a talk Chief keeps the entries it looked up until
the session starts anew, so the next answer still gives their dates.

`look_back` finds it by its words and days, the newest first, and is a model's only way to it: nothing of it is ever given ahead. Some things
about it are held by code (`brain/back.ts`), as a model forgets them:

- It is opened only where the person's words name a time that is over: "last month", "two weeks ago", "when did", "tháng trước". Asked how
  something is now, the tool refuses.
- When the question is about a past period and neither a lookup nor the messages found for it give an answer, Chief names
  the gap. “I have no record of last week.” An empty search cannot tell Chief the work is done.
- Whatever Talk says out of it has its day: "On 12 November: …" goes before a sentence that names none, or another. A sentence that tells it as
  if it were so now is not said. What the page has as much of is of now, and stays as it is.

Asked about a stretch of time that goes on until now, or was part of today ("anything in the last hour?", "what happened this morning?",
"anything since I went to lunch?"), code gathers what falls in it, from the page and the journal together (`brain/stretch.ts`): a thing that
was done within the hour may have left the page already. No model works for it ahead, and the journal is read no further back than that time.

- Three things at most are told: what needs the person, then what is done, then what is stuck; and how many more there are, which come when
  they ask what else.
- What they have heard is not told again, and with nothing new Chief says so.
- Out of the journal comes only what was done, and only where no later line of that project says how the very same thing is since. What was
  stuck, waited or was under way there is not told: how that is now stands on the page.
- Where an agent wrote something in that time that the page has not taken in, where code is not sure that something was done or is so still, or
  has no words for the ear, the model tells it, from the same lines. Code never says "nothing new" of a line it could not
  read. In Vietnamese the model still answers from the page alone.

## Forgetting

`harness chief forget` deletes all that Chief keeps for the account, on each of the person's computers. It says so once it is
so, and never before.

1. **Chief ends.** The devices process stops it, and waits until it lets its folder go: it holds `run.lock` for as long as it
   runs, sessions and all. So nothing of before is in a memory that could write it again.
2. **The folder goes, whole,** whatever part of Chief wrote in it, but for what has none of their words: the person's own model,
   a setting (`own-model.json`, [Your own model](#your-own-model)), and Chief's own program (`engine/`), without which it would hear nothing for minutes. `book.json` is left, with new letters and with what is
   forgotten: how many lines of each computer were there, which is exact where a clock is not, and the time, for lines that had
   not come here. None of it is ever taken from another computer again.
3. **Chief starts over,** from the agents' last day.
4. **Each other computer that is on does the same** before the command ends. One that could not be told is named, `MacBook is told
   when it is back`, and is: by the computer where it was said, or by any where Chief works. What was forgotten is the first
   thing two computers tell each other, so nothing of it is given or taken before. What was written there after it stays,
   but for what goes on about something from before: a decision they answered since, a rule they dropped, a call of theirs from before that
   Chief looked back at only then, and what left the page since but was a fact before. The words that are on their way to an agent are followed no more: their digests are kept beside the folder.

- *It breaks off* (a crash, a file another program holds): `book.json` says so, and the folder is deleted before anything in it
  is read again. The command says that it may not be done.
- *No devices process:* then there is no Chief here. One is started for the other computers' sake; where Harness does not run,
  the command deletes the folder itself and says that the others were not told.
- *Not in it:* what the agents keep themselves, which is where Chief starts over from; a computer that is not linked with the
  others, whose Chief is one of its own.
- *Their own model:* the GPU server forgets it as Chief starts over, and is asked until it has ([decision-model.md](decision-model.md)). Where they have
  set Think to a model of theirs since, nothing of ours is asked any more, and it is gone there after 30 days.

Measured on two computers over the end-to-end relay: gone here 80 ms after Chief ended, on the other 100 ms later, and both
Chiefs ready again within two seconds.

## Behind the sign-in

Someone with no key file has the model and the voice through their Harness sign-in. The server has it since 2026-12-31
(backend 1.5.49).

| Route | Takes | Gives |
|---|---|---|
| `POST /api/chief/token` | a computer's sign-in | `{token, expiresIn, model}`: a token for 30 minutes |
| `POST /api/chief/v1/messages` | that token, Anthropic's Messages format | the model's answer, streamed through |
| `POST /api/chief/v1/chat/completions` | that token, `{messages}`, each of words alone | one word of the model, and how likely each of the others was (`logprobs`) |
| `POST /api/chief/speech` | a sign-in, `{text}` of at most 1,000 letters | 16 kHz mono PCM16, streamed through |

- **The token** opens Chief's model and nothing else of the account's: Claude Code holds it for days beside other agents'
  words. It ends with the computer's session, so a person who signs out is refused at the next request, by every server.
- **Renewed with no restart.** Claude Code runs its `apiKeyHelper`, `harness __chief-key`, every 20 minutes and whenever the
  key is refused, and goes on in the same conversation. Chief's own process holds one in memory (`ModelAccess.key`). A key
  file goes the same two ways.
- **The relay is asked for words alone.** A question is made anew, to its last part, from the fields that are named in
  `backend/src/lib/chiefRelay.ts`, each of its own kind: words, the caller's own tools, and how to answer. A field or a picture that names
  an address would be an order to the relay: a server to call, a thing to fetch. So a field that is not named stays with the server. A
  part or a tool of another kind is refused, and so is what is nested more than 100 deep. A tool's form may point into itself alone. Of
  the format's trials the three go on that Claude Code names in Chief's sessions. What a newer Claude Code adds has to be named there first.
- **An answer's failure is told in the server's own words**, for a relay's can quote what it was sent. That holds within a 200 too: an
  answer is made anew as a question is, a stream event by event, and one that is no stream once it has come whole. An error in it, or an
  event with other than the format has there, ends a stream with a fixed error; an event of an unknown kind is left out; and one that ends without its end is broken off, for its caller to ask again.
  Where nothing had gone on yet, it is refused as any failure is. They are counted as `failed` and `cut`.
- **One word** (`cli/src/chief/brain/reason.ts` `chancesOf`) says for whom something was said, what a second reader takes an answer
  for, and whether the page bears a sentence out. Only the messages are the caller's. One token, no thought before it and the twelve
  likeliest beside it are the server's: what a caller says of the template goes into one that the relay runs. It has its place, its
  room and its share of the day among the model's answers, and a name of its own in the measures (`word`), as the person waits for
  it. Without this route each of the three gives no answer, and code decides alone.
- **The server chooses** the model and the voice, and alone holds the relay's address and key (`CHIEF_RELAY_URL`,
  `CHIEF_RELAY_KEY`). The voice is one of ElevenLabs', with a key file too. A feeling is a tag in the words
  (`[cheerful]`): she plays it and does not say it.

- **With no voice service** (`cli/src/cable/chiefKept.ts`): the relay refused every request for hours on 2026-12-29, and a person
  who tapped the light got no word and no sign. The sentences for such an hour (`cli/src/chief/standby.ts`, and those that the devices
  say by themselves, in both languages and first in the one they have, as they may speak the other) are made once with each voice, one after another, as a Pro comes and as soon as the voice is seen to work, and kept as
  sound on this computer. A piece of a clip that is just one of them is said from there, at once, and so it is when the service
  works.
- **What the first sound of an answer waited for** is one line of the log, in numbers alone: `talk: first sound 1210 ms after their words · sentence=310 check=620 voice=0 ahead=yes`: from their words to
  the sound, to its first whole sentence (below 0: written before they were through), how long the first check of a sentence took (`claims.ts`), and its voice, and whether that was begun before it was to be said (2027-01-02).
- **A voice slow to its first sound** (`sooner` in `cli/src/cable/chiefVoice.ts`) is asked a second time after 1 s, beside the first. The one that begins sooner is heard, and the other is
  stopped; one that fails meanwhile is no failure while the other may still come. On 2026-12-31 58 clips of 59 had their sound within 0.8 s, and one after 3.2 s. Its letters count twice in the
  day's speech. Not beside another clip: the service speaks four at once for one person.

**What a model of others is given** (`brain/outward.ts`). Talk and Ideas, where Harness chose DeepSeek for them, are given no code: every
fenced block, and every indented one whose lines read as code (an indented list or quote stays), is "[code left out]"; of what an agent
ran, its first words. Keys are masked before anything is cut, as half a key is no key to the mask, and once more as it leaves, through a
door of their own each (`brain/door.ts`). Of a message they get a few sentences, 500 letters at most, cut where a sentence ends and said
to be cut ("[the rest is cut]"), or they tell half a thing as the whole. Of an agent that asks, its question is kept whole, with the
questions just before it, and before them as much of its start as there is room for, the middle said cut ("[the middle is cut]"): what
it asks, and what of. Only where the question fills the room is the start cut ("[the start is cut]"). Where no sentence ends late enough
to keep two thirds of the room, it is cut at a word. "Done. [the rest is cut]" kept nothing of what was done, and an agent's line of 140
letters that kept only its question lost what it asked of: the answers got worse by both (talkScore, 30 Dec). The person's own words and
Chief's are not cut so. Of a search, where the words stand, on one line; the code comes out of the whole message before that, since on
one line no fence or indent is left to find it by, and a cut inside a long block leaves none of its fences. Think, on Harness's own model, reads it all as it was written, masked.
These run on Talk's model too. `line-says` gets the one message of an agent that is said on LIVE, its first 1,500 letters and its last 2,500, masked
and with no code, and what the person had said to it; `line-whom` a note for an agent that nobody ended, or a softer word in their pause on the light, what they had said before and what was said to them last; `small-talk` what they only tell, and what Chief said last; `through` what
they have said since they began, and what Chief said last; `lasting` the order or answer about to go, with the question it answers; `guard` the same, with the end of the
message it was asked in, masked; `orders` the names of the agents and what was just heard; `one-order` an order that was read back to them and what they said to that; `changed` an order that an agent has just got and up to three that it had before; `tells-it` what they want an agent asked for, and what Chief would say of it; `other-part` an order that just went, its parts, and the thing they named behind a no; `touches-it` a question that is open with its ways, what they said beside it and what Chief said to that; `order-for` the name of one of them and what was just heard; `near-name`, and `near-name-english` for a sentence in English, what was just heard, as written and with the name in it that a word of it sounds like; `picks` an order, which agent Chief asked it was for and what they said to that; `claims` what they said, and one sentence that Chief wants to say to it; `opens` what they asked an agent for, where that is words that somebody says, and the few odd words that came back; `quotes` what they said, one sentence in which Chief has an agent say something, and what that agent wrote of late; `quiet-over`, while Chief is quiet, how they asked for that and what they say now, 400 letters of each; `done` what they had asked an agent for, its first 1,200 letters, and the last 3,000 that it wrote last; `settled` the last eight lines of the talk and what went to whom, what they said, and the question of the agent with its options or the message about to go to it; `fits` the last eight lines of the talk with what went to whom, what they said, and the message about to go to an agent; `which` the same lines, what they said, the agent that was picked with what was said last by and to it, and the names of others; `needed` an order about to go, with all
that they said in that breath. What is not for the agent, by that one word, is left out of the quote beneath the order; in doubt, or with no word in time, all of it stays.

**Who reads their words** (`brain/helpers.ts`, held to every prompt and session by `brain/helpers.spec.ts`). On Harness's own model:
`think` (what the person and every agent wrote, masked, to keep the page and open what needs the person), `think-look`, `think-words`, `think-check`,
`think-still`, `think-say`, `think-about`, `think-comes`, `topic`, `in-theirs`, `in-theirs-same`, `think-unlike`, `think-passing`, `think-borne` (one word each), `think-nears`,
`think-ends`, `think-pick`, `think-why`, `think-proposes`, `ideas-check`, `report`, `asked-for`, `past-ask`; for the model of their
own calls `past-who` and `think-undo` (one word each, [decision-model.md](decision-model.md)), `past-speaks` and `past-answers`. On a model of others
where Harness chose it: `talk` and `ideas`, as above, `whom`, `done`, `through`, `small-talk`, `lasting`, `guard`, `orders`, `order-for`, `near-name`, `near-name-english`, `picks`, `changed`, `one-order`, `tells-it`, `other-part`, `touches-it`, `claims`, `quotes`, `fits`, `settled`, `needed` and `quiet-over` (one word each), `reads`, `line-whom` (one word: whose a note of [LIVE](live-talk.md) was that nobody ended, or a softer word on the light) and `line-says`, which says an agent's message there. `own`: the model of their own calls, on our GPU servers. `hearing` and `speaking`: the
transcriber and the voice, through the Harness server.

**What leaves the computer, where it goes, how long it is kept**

| What | Goes to | Kept |
|---|---|---|
| What agents and the person wrote, keys and tokens taken out; Chief's page, decisions and prompts. Once, of the month before Chief: what the person answered an agent that had asked them something, and the end of what it had said, 280 at most | the Harness server, the relay, our GPUs | nowhere: in the server's memory while the request passes |
| With a key file, for Talk and Ideas: Chief's notes (the page, decisions, rules, one line for each agent), what the person says to Chief and wrote to their agents in two days, what others were heard to say beside the Pro while a talk is on, and what those two look up; on LIVE the message of an agent that is said aloud, with no code. Keys are taken out once more as it leaves (`brain/door.ts`, `brain/tools.ts`, `brain/ideas.ts`, and by each small question itself) | the relay, and DeepSeek's own service | as DeepSeek keeps what its API is sent: its terms, not ours. Asked where their words go, Chief says that DeepSeek reads them |
| The words a voice note is likely to hold: names of the person's agents, tabs and computers, and what waits for them, 50 at most | the Harness server and its transcriber | nowhere ([Heard right](#heard-right)) |
| What they decided, each night that some are new: the question with its options and facts, what the agent proposed, what Chief said of it, and what they chose and said to it, with no name of a person, an agent or a computer. And each question that opens, the same of it ([decision-model.md](decision-model.md#where-it-learns-any-number-of-gpu-servers)). Nothing where Think is on a model of their own | the Harness server, and through it the GPU server that has their decision model | what they decided until it has learned from it; the model that came of it with their account. A question nowhere |
| That this computer fetches Chief's own program: its internet address and which kind of computer it is, and no more | npm's registry | as npm keeps what it is asked |
| The words Chief says | the Harness server, the relay, ElevenLabs | nowhere: each request asks ElevenLabs to keep nothing (`enable_logging=false`) |
| What the person says to the Pro | the Harness server and its transcriber, as every voice note (`backend/README.md`, Voice) | as every voice note |
| The computer and session Claude Code names in `metadata`, and its headers | the Harness server, which takes them off | nowhere |
| How many tokens and letters the person used today | Redis | two days |
| A token's digest | Redis | 30 minutes |
| That a request failed: the account's id, a status, how long it took | the server's log | as that log is |

Two of these are others' to keep, and are confirmed before a release: that the relay and the GPUs log no request, and that
the relay's ElevenLabs account has zero retention, which ElevenLabs gives enterprise accounts alone. With a key file the
computer asks the relay itself, with the same setting.

**Limits a person:** 32 questions and 4 clips at once; 2 billion tokens and 100,000 letters a UTC day; 4 MB a question; 90 s
without a byte and ten minutes in all for an answer, 10 s and 30 s for a clip. Until the relay says what a question used, it is
taken for a token for four bytes, which holds for words in any script and is too few for a row of digits, and the longest answer it asks
for. So it stands where the caller leaves before that, for an answer of another kind than was asked for, and where the relay's time ran
out, as it may have been at work on it. What a refusal took, or a relay that was not reached, is given back. A question has come whole
within 30 s, and is no longer as it goes on than it may be as it comes. A server holds 256 MB of them, 16 MB of one person's, by what has
come of each, or by what goes on of it where that is more, and not by what it says is coming. In memory that is twice as much, whatever a
question is made of (16 of 1 MB: 31 MB, local, 2026-12-30): what it was read as is let go of before the relay is asked.

**The design check** ([rules](../../../docs/feature-design-rules.md)):

1. Growth: two counts a person a day and a digest a token, in Redis, each gone by itself. Nothing in MongoDB.
2. Concurrency: a day's count is checked and added to in one step, so two servers never both take the last of it. A place
   among those at once is a lease of 30 s: a server that dies gives it back.
3. Read cost: six small Redis calls a question, and MongoDB only when the sign-in was not read for 30 s.
4. Scale: the server adds 1.3 ms to what Talk asks and 12 ms to a conversation of 1.3 MB (local, 2026-12-29).
   `chief_first_byte_seconds` rises before people notice, then `chief_answers_total` by outcome.
5. Compatibility: a computer that has Chief before its server does says "this Harness server has no Chief yet". An older
   computer never asks.
6. Migration and rollback: none. The server goes first; taken back, Chief says nothing and the log says why.
7. Audience: a token is one account's. No route reads anything back.
8. Identity: the person's own sign-in. Signed out, Chief is refused: never another account's sign-in, never a key of ours on
   their computer.
9. Failure: the light stays and Chief says nothing. The computer's log says once what is missing; the server's names each
   failure of the relay. A broken answer is asked for again by Claude Code; a conversation too long begins a new one.
10. Platforms: macOS, Linux and Windows the same. The helper is quoted for Windows' `cmd`, which no test has run yet.

## Your own model

Each of Talk, Ideas and Think runs on Harness's own model unless the person sets their own: an address that speaks Anthropic's
format, the model's name there, and its key (`shared/ownModel.ts`).

- **Kept** in `own-model.json` in Chief's folder of the account, 0600, written whole and renamed into place. On Windows, where
  mode bits mean nothing, it is the person's profile whose ACL lets only them, SYSTEM and administrators read it, as for every
  private state file. No keychain, on any system: its dialogs are a nuisance. The key is in no line of the book, no log, no
  trace and no argument. Claude Code gets it from `harness __chief-key <mind> <tag>`, Chief's own process from memory.
- **Set once for every computer of theirs.** It goes in Chief's exchange (One Chief, every computer), end-to-end encrypted to
  each of the account's computers alone, in a field of its own beside the book's lines. Each mind has a version: a count, and
  the computer that set it. The higher one stands everywhere, and between equal counts the higher computer id. Set back to ours,
  it is kept as such, so that it goes back everywhere. A computer that is off gets it when it is back. A computer taken out of
  the account is asked nothing more. A Chief older than the field neither gives nor takes it, and what is here stays as it is.
  Where it changes, Chief starts again on it.
- **A new address asks for the key again.** A key is kept with its address, and never goes to another. Until Chief starts again on
  a new one its sessions still ask the old address: a key is given only for the address it was set with, and the helper names the
  address it asks by a tag (16 hex of its sha256), so a key set since for another gives none there.
- **Its address** is https, or plain http only to this computer itself. No request of any mind follows a redirect, so a key
  never goes on to another host.
- **Where it fails,** that mind stops and nothing goes to ours in its place. Talk says it is their own model that does not
  answer, once; after that as any model that does not answer. Only a model of Harness's own falls back to Harness's other one.
- **How it does** at its last call on this computer is kept in `own-model-state.json`: not answering (`down`: no answer in time,
  unreachable, or an error of the server) or its key refused (`key`: 401, 403). `harness chief model` and Harness Device's Chief
  models show it beside the mind, and that a key has not come to this computer yet (`waiting`). A call to their model tells
  nothing of ours: whether our server takes our key is watched by our own calls alone (`brain/reach.ts`).
- **Their model's one-word checks:** whether a project's notes bear out a sentence, whether the notes bear out what Talk is about to
  answer, and Think's pick with the person's past calls beside it are asked of the mind's model as one word in text, with no
  thinking first. Anything but that word is the safe side: not borne, not said, no pick; options that come out even are no pick.
  Measured on made-up sets with deepseek-flash (2026-12-30, `brain/testing/measureTheirs.ts`): as good as ours or better.
  So are the talk's own: whether an order can be taken back (`lasting`), whether they are through with what they say (`through`: that,
  and Chief's last sentence), whose a note on LIVE was that nobody ended (`line-whom`), whether
  they would think that something went by what Chief says, where nothing did (`claims`), whether a message is what they want that agent to get now
  (`fits`: the last eight lines of the talk and what went then, as well), whether they want that agent told now (`settled`: the same), whether the quiet they asked for is over with what they say (`quiet-over`), whether an order for an agent is in what they just said (`orders`), or one for that agent beside the one that got its own (`order-for`), whether they call somebody in the room by name (`called`), whether they state that what they were asked is done or not needed, or take their answer back (`gone`), whether they pick the agent they name to "Which one?" (`picks`), and whether an agent has to know what they said beside its order (`needed`). What nobody can read there is read back, or not said, or not sent.
- **What needs the model's odds, and theirs gives none:** whether words were for Chief (`whom`). With a model of theirs for the talk nobody is asked, and code's own rules tell. What
  their words are to a question (`reads`) it is asked too: the one word it writes counts.
- **What stays on ours whatever is chosen:** whether what Auto would answer is a small thing (`think-undo`: the question and the message that asks it, whole).
  Hearing and the voice too: they go through the Harness server on the sign-in, or a tester's key file, and read nothing of this setting.

## Heard right

A person says mostly the names of their agents and the words of what waits, and the recognizer knew none of them: what it
made of an answer went to an agent as one, in other words than theirs (2026-12-29). So a note goes to it with the words it is
likely to hold, and comes back with those it doubts. Every dial's voice note does. Built and tested on this branch; no server
has it until a release.

- **The words** (`cli/src/cable/voiceTerms.ts`), the likeliest first, are read from memory as the recording's stream opens. That
  is before the microphone does (`voiceAhead.ts`): as a Pro is plugged in, and while Chief says what it opens after, as a stream
  takes 0.8 s to open. One that gets no sound within 13 s is closed. Before all else, 20 at most, what is said for many agents: a tab's
  name, a word or a part of the title that two of them have in their names, a project's folder where two work in it, and a word that no
  recognizer can know ("gateUS", "T480"), those of the agents they wrote to last first. A term helps the phrase that it is, and none of
  its words: in "gateUS Night Shift PM" the project's name alone was helped by nothing, and was heard as a person's (2026-12-30). Then to
  Chief: the question they talk about, with its options; the twelve agents they wrote to last on any computer (`chiefKeys`); the next
  seven that wait, each by its topic and its agent; the other agents, the tab's too; their computers; the rest that waits; then the
  other options. To an agent: its own name, its tab's and those of the agents there. Each as it is said: a title as Chief
  calls it, a short choice whole, of a longer one the words that say what it is about. 50 at most: Deepgram advises 20 to 50, as with
  more it hears some where none was said. For the same reason none that is made of everyday words alone ("Yes", "Not yet", "Send it",
  "Để sau", an agent called "Later" or "test"), which are heard right without help: a yes that nobody said would send. A text with a
  key in it is left out whole, by the filter of rule 5; an address, a path, an id and a number are no words.
- **A name that comes out as something else all the same** (`cli/src/chief/brain/nearName.ts`). In a sentence of Vietnamese the terms do not help: of 42 English names a computer's voice said there, 3 came
  out right with them and 3 without; listening in English 18 of 18 did, and 13 without (2026-12-31). So "Docs" is "George" or "do", "Garden" "ga đơn". Where an agent's name stands ("tell … to", "have …" and "let …" as a sentence begins, "nhờ …", "what did … say", "… nhận được")
  code holds what is there, one word to three, against each name: how each part begins, its vowel, and how it ends. Where one is near, the talk's model sees the sentence as written and with the name in it, and says which was said
  (`near-name`, one word): "Đọc xong chưa?" is no question about Docs. English has a question of its own (`near-name-english`): there a first name that many have is somebody they know ("Ask Nina if she got it", with an agent called Linen), and in Vietnamese it is mostly an agent's. It has to be surer of one syllable than of two or three, and in Vietnamese surer than in English, where fewer words of its own sound like a name where one stands ("sharp" of Shop, "ducks" of Docs). What is a question and no more is answered for that one at once, with its name in the answer, as nothing goes to anybody by it (`isOnlyAsked`: with an order behind it, or a word about telling somebody, the name is asked for as below); where it asks what went there ("What was my last message to Shaw?") no model looks at the word first.
  In a talk about it an order goes there at once, and what they hear says the name: "Sent to Docs!". Else that one is asked for in a word, "Docs?", or two, "Docs hay Shop?", and what they had said is kept: a
  yes, or the name they mean, sends the order, and no reader is asked anew whether it is one (2026-12-31: "Docs?", "Shall I tell Docs: …?" were half a minute). From then on that word is that one. They are asked once for one order, never twice.
  A name that they spoke of as somebody ("Gordon called about the roof"), or that Chief brought up, is that one's own: nothing goes to an agent by it, and nobody is asked for one. A no ("No.", "No, Mia.", "Not Menu.") has what they had said go on as they said it, to what stood before
  them then, and a word is asked about once in a talk. Nothing goes by the sound alone; with no word from the model in time, none of them is asked for.
  Where the whole of it is one order to a written name that nobody has ("Tell George to water the pots."), and none of theirs is surely meant, code asks "Who should I tell?", and no model guesses: "Garden." alone sends their own words
  there, and a no ends it. It is not asked where an agent waits for an answer, as "Ask Mia about it." is one, nor for "Tell Mia that the soup is hot", nor twice for one name in a talk.
  Where somebody is told something by a name that sounds so much like one of theirs that code would take it for that ("Tell Gordon to", with a Garden), no model is asked: it is Garden, and out of a talk about it "Garden?" comes at once. An order had gone there unasked
  (2026-12-31). A name is right as it is written, by a word of it, and with its words run together or an "s" behind it. And whoever picks the agent, `tell` sends nothing to one that they named by ear alone, nor to one they said no to.
  Where what it is to do cannot be taken back, both are one question, "Should I ask Shop to take down the old banner?", in a talk about Shop too, and a yes to that is the read-back. So it is where nobody could tell in time. A sentence that asks or orders something else beside it has the name asked for first. Six times each on made-up sentences (`testing/nearScore.ts`): in English 58 of 67 names were asked for, none of nine first names that sound like an agent's, and no word of its own; in Vietnamese 59 of 70 names, and of the ordinary words one in six hundred times. 0.6 s in the
  middle, and only for a sentence with such a word. A rarer name of a person that sounds like an agent's is asked for too, and so is mostly a thing they mean to have ("Have cartons by the door"), which few say to Chief.
  Where the model asks by itself whether that one is meant ("Nobody here is called Gordon, do you mean Garden?"), in whatever words, what they had said is kept with that question as well, and their yes takes it along: they had a second
  question to the same order (2026-12-31). A yes to "Garden or Shop?" says neither: what would go is said back first.
- **The stream is open before the microphone is** (`cli/src/cable/voiceAhead.ts`): one is opened as the Pro has all that Chief says, as they are listened to on with nothing said, and as a Pro is plugged in. One that nobody speaks into is let go after 13 s, or as the talk ends.
  A connection that is not open within a second hangs, as it takes half of one: another is tried beside it, and in its place a new one each two seconds, for six in all; the first to open gets all of the sound so far, and the others are closed. Where they are through and none is open,
  the clip goes as a whole at once (`voiceStream.ts`; it had waited, and Chief spoke after 6.5 s instead of 2.7, 2026-12-31). The log's line has `tries=` where there was more than one.
- **On the stream** (`/api/voice-stream-ws`): with words to name the computer opens it with `terms=1`, and any other stream is as it
  was. Then `{"type":"terms","terms":["Phone prices","desk plants"]}`, once, before any sound, and only when the server's `ready` says
  `"terms":true`: one from before them ends the stream on a frame it does not know.
  Deepgram takes them in the open stream (`Configure`), so the note waits for nothing.
- **With an upload** (`/api/voice/stt`): the header `x-harness-voice-terms`, the list as JSON in base64url. A Vietnamese upload is
  nova-2's, which takes none; the stream is nova-3's in every language.
- **The server** checks them again (`backend/src/lib/voiceTerms.ts`): 100 at most and 60 letters each, words alone, 500 tokens in
  all, which is Deepgram's own limit. A stream's list past that is left whole, so the computer cuts it first, by the same count and the
  likeliest kept. One that is refused all the same costs the note nothing: it is heard as before.
- **A word it doubts** has a confidence under 0.65, where Deepgram's own scale says "very likely wrong". It stands in `unsure`: of
  the server's `partial`, `done` and upload answer, and of `perhaps` and `heard`. The fallback transcriber doubts none.
- **Two languages at once** (`cli/src/cable/voiceEars.ts`): on a dial set to Vietnamese what is said to Chief goes to two streams, one for
  Vietnamese and one for English, as people change from one sentence to the next and a stream keeps the language that it was opened for.
  The English one's words count only where the Vietnamese one has none in the end, or some that are no Vietnamese, by its marks and syllables;
  at a pause where that one is sure of nothing Chief may think about them ahead, and nothing is done on them before the end. Of
  102 texts made of Vietnamese clips all stay, and of 42 of English ones 40 go to the English stream (2026-12-31). It costs the
  day's voice twice. A note to an agent has one stream, and so has a dial set to any other language.
- **The fallback transcriber is asked at the pause**, 0.2 s after the Pro told of it, where no stream has a word by then, or far too few for the sound: it
  counts against their day of listening as the stream does, and of 490 recordings that were sent so in a day it was of use to 31, each of them such a one (2026-12-31). The
  microphone waits anyway, and the words are there as it shuts, not 1.6 to 2.2 s later. They count only where nothing at all is
  heard behind them. Once for a pause, twice for a recording at most. Where the stream made out some of it and then does not end, they are
  taken 0.7 s after the end of the recording: a stream that ends does so within 0.34 s, and one that did not was waited for for 2.5 s and the clip
  asked for anew, 3.3 s in all (2026-12-31).
- **Far fewer words than speech never count as they are.** The stream hears one language: "Yes, … but not today." on a Pro set to
  Vietnamese was "Yes,", and an agent had it (2026-12-30). So the computer counts for how long somebody spoke in a note to Chief
  (`spokenFrom` in `cli/src/cable/voiceLevel.ts`). More than 0.4 s and 0.1 s a letter, or more than 0.4 s behind what the stream was
  sure of, and the whole recording is asked of the fallback transcriber, which hears both; nor are its words sure at a pause. Where that
  one gives nothing in 2.5 s, or too few as well, or no more letters than were known, every word is doubted and Chief asks back,
  before any of them goes to an agent: "do it" to an offer of its own too, and the very same said twice
  (`isAllDoubted` in `cli/src/chief/brain/heard.ts`). A clear yes, or a clear name to "Which one?", says nothing of what may be missing
  in an order before it: that is said back first, and so is what they had said beside it. After the third time in a row in one talk it asks no
  more, and what waits stays on the screen. Words that may be somebody
  else's are asked back each time, and not counted. Of 435 made-up answers and orders in seven
  voices none is asked again in a quiet room or with others 14 dB under the voice, and 4 with others 10 dB under it; of 50 such halves it
  finds 50, 50 and 45. Not found: a few words lost off the end of a long sentence with no pause before them, and those said far lower than the rest, or
  hardly over the room: under a third of the loudest, or three times the room, is no speech here.
- **Too many letters for the sound.** Chief allows ten letters plus fifty per second of sound
  (`isTooMany` in `cli/src/cable/voiceLevel.ts`). A short yes still counts even when nothing sounded. In one
  trial 32 letters in 320 ms exceeded the limit of 26, and 48 in 220 ms exceeded 21. Chief checks both the words
  known at a pause and the final transcript, including a second recognizer's answer. The rejected words never reach
  the talk. Chief asks “Could you say the whole message again?”, as it does where 0.6 s of speech or more gave no word at all. Where nobody spoke in that sound, words that were made up of it are no turn: nothing is said. Right behind its own
  last word, and at the first after a touch, it asks with others about too; else not where someone else was heard lately. It asks once: a second
  one behind that is only listened to. A yes to that cannot answer the old question. An ordinary silence stays silent.
  Sound here is the most that may have been speech (`mayHaveSpoken`): all that stands over the room, be it ever so low, and
  all that is loud beside the loudest, however loud the room is. Counted as loud speech over the room, a true sentence was
  rejected in 9, 60 and 99 of 100 at 10, 6 and 3 dB over a fan, in 2 where it began at the tap with no quiet around it, and
  in 95 from a voice as low as 120 in a quiet room; now in none (233 and 420 made-up sentences). What stands under the words
  of a room with nobody in it is still found, up to an office's noise.
- **Nor do words that they were cut off in.** A recording ends for a pause, of which the Pro tells (`chief.control pause`) or
  this computer (`chief.heard over`). Where somebody speaks in that very pause, for more than 60 ms from 0.35 s before it was
  told, their next word was missed: every word is doubted and Chief asks back, and nothing is told at the pause. What is spoken
  up to the end of the last word that was made out is no speech in it: that word may still sound as the pause is told. What
  began in the 0.2 s before it was made out is the next word. With no wait for anybody: where the pause is told 0.45 s after the
  voice, of 149 made-up plain answers none is doubted, in a quiet room or with others under the voice; of 450 with 0.1 s or more
  of a missed word in them all are in a quiet room, 447 with others 14 dB under it and 425 with them 10 dB under it. A "No"
  drawn out over more than 0.6 s can be, for its few letters. Somebody who talks on beside them within 10 dB of their voice
  counts as they do, and a plain "Yes." is asked back. A tap that ends it in no pause is not looked at.
- **A limit alone is no yes** (`isOnlyLimit` in `cli/src/chief/brain/deliver.ts`): "until six", "only for the kitchen" or "not in Europe", to a question that wants a yes
  or a no, is read back ("Shall I tell Docs: until six?") and goes with the next yes. An option's own words are that option, and no limit. So is "without the seeds then" to "with seeds, or without seeds?" (`isInOption` in `cli/src/chief/brain/second.ts`): it is not said behind the option a second time.
- **Nor does a yes with a limit go as a yes alone** ("but", "only", "except", "unless", "until", "nhưng", "chỉ", "trừ"): "Yes, but not today." was
  made out as "Yes. But Yes.", and the yes went. To what Chief had said back it is said back once more, with the limit in it: "Shall I tell
  Docs: stop, but only on Friday?" To an agent's own question it goes whole where it was said in one breath, and is asked back behind a full
  stop, which the recognizer writes for a pause, and "if", "when", "after" and "without" right behind the yes are limits too.
  Where the limit breaks off ("Yes. When shop" of "when Shop is done", "Yes, but only") or says nothing, they are asked for it: "I only heard: when shop. Could you say the
  whole message again?", "But what?". A yes to that sends nothing, and the question is put again (`isHalfLimit` in `second.ts`). A "no" that belongs to its words stays with them, in what is read back and in what goes: "No more steps", "không thêm nữa" (`behindAnswer`). What cannot be taken back is read back with whatever stands beside the yes, in one breath or not (`second.ts`).
  The time of each word is not known here.

What it is worth is measured by `backend/src/heardRight.ts`: a folder of recordings with an office under them, each heard twice,
without the words and with them, and scored by what was said. Thirty sentences and the words a computer would name are beside it.

**The design check** ([rules](../../../docs/feature-design-rules.md)):

1. Growth: nothing is kept. The words live as long as their note.
2. Concurrency: N/A, as each note has its own.
3. Read cost: what the devices hold already, 1.6 ms with 49 decisions and 116 agents. 2 KB more a note.
4. Scale: a thousand agents give the same 50. The server's line for a stream says how many it was given and how many words were
   doubted, never which.
5. Compatibility: the two bullets above for an older server. An older computer names none and is answered as before, with an
   `unsure` it does not read.
6. Migration and rollback: none, in either order. Taken back, a note is heard as today.
7. Audience: the server passes them on with the sound they are said in, and neither keeps nor logs them. Deepgram trains on
   neither (`mip_opt_out`) and writes `[REDACTED]` in its usage records, the one place it keeps terms (`redact_usage`). The
   fallback transcriber is given none.
8. Identity: the person's own sign-in, as for every note.
9. Failure: with no terms, or none taken, a note is heard as before.
10. Platforms: macOS, Linux and Windows the same.

## The decision record

The types the parts share are `cli/src/chief/types.ts`: `Reader` (Listen), `Brain` (Think, Talk, the tools), `Devices`
(the devices process) and `Decision`.

```json
{ "on": "k3f9a2bc", "n": 87, "w": "…",
  "id": "d142-k3f", "t": "…", "kind": "ship", "agent": "<id>", "machine": "<id>", "message": 412,
  "saw": { "at": "…", "text": "<digest>" },
  "question": "Open the beta to everyone tonight?", "options": ["Yes", "Keep it closed"],
  "facts": ["31 of 31 checks pass"], "spoken": "The beta is ready. Open it to everyone tonight?", "tone": "cheerful",
  "topic": "Beta launch", "due": "…", "because": "Only you can say who sees it first.",
  "about": "It's the first version of your app that others can use. It waits only for your word.",
  "proposed": 0, "pick": 0, "yes": 0, "no": 1, "why": "…", "by": "<model>", "brought": "…", "beside": 16, "still": "…",
  "order": "…", "call": 1, "words": "not europe yet", "reason": "euros untested", "how": "said",
  "sent": [{ "agent": "<id>", "ok": true }], "outcome": "done" }
```

A decision is a line each time it changes, from any computer: `on`, `n` and `w` say where and when it was written. The one
where `how` is `said` stands; with none, the one with the greatest `w`. `message` is the number the message has on the computer
that wrote the line, 0 where it had not read it; `saw` is the same message for every other, in `also` too.

`order` is there only on an idea of Chief's own (`kind` `idea`): what `agent` is asked to do on a yes.

`how` is `said` (to Chief), `typed` (to the agent), `later` or `moved_on`. One put off comes back at `until`, an hour on
unless they said when, and always before `due`. `isSet`: they named that time themselves. `also` names the other agents that wait on the same answer, `[{"agent":"<id>","message":88}]`: the
person is asked once, and the answer goes to each. `screen` is the question open on the agent's screen it is about, and
once that is gone the decision is too. `yes` and `no`: the option a bare yes or no to `spoken` takes, left out when that names
two ways. `still`: nothing said until then answers it. `brought`: which text of the looks opened it, or `think` where none did.
`proposed`: the option that the agent itself proposes, -1 where it proposes none of them, left out where nobody asked that. `by`
is `own` where the model of their own picked: then `sure` is its share of all the options, 0 to 1, and `recalled` what recalling
picked beside it, in place of `beside`.
Kinds: `ship`, `design`, `scope`, `order`, `access`, `spend`, `delete`, `fix`, `other`. One that Chief thought up itself is an `idea`: its
`message` is 0, as no agent asked it, and `order` is what its `agent` is asked to do on a yes. Their own model is not asked for a pick
of one, and it is no past call to recall: `pick` is always the yes.

## Learning

Chief learns how the person decides, from the first day and by itself: [the personal decision model](decision-model.md), a part of its own
(`cli/src/chief/decide/`, `devices/harness-pro/training/`). What the rest of Chief has to know of it:

- Each decision has `pick`, what Chief would take, written down before they answer: by a model of their own, or while there is none by the
  12 past calls most like it and the last ones of the same hours, which stand before the question for both. The looks, which say whether to bring something, never see a past call or a pick.
- The mode on DECISIONS says what becomes of it: in Advice they hear it, in Auto Chief takes the small things that their agents propose, but not what the agent asks that they are talking with themselves, in Ask they decide alone.
- Every decision they take teaches it, through Chief or at a keyboard, on every computer of theirs. `later`, `moved_on`, an idea of Chief's
  own and what Auto took do not.
- What they had decided before Chief was there, and what they type to an agent since then that Chief never opened, is in the same file, with `"imported": true` and an id `t3-…`, for the pick alone
  (`Decisions.past`): it is in no list, light, count or talk.

## Trying it

On a tester's own Mac, from a checkout of this branch, with a firmware image they were given:

- `devices/harness-pro/scripts/chief-try.sh --firmware harness_pro.bin` checks everything first and says in a line what is
  missing, builds this Harness in place of theirs, and has it update the Pro over the cable. Their agents keep running.
  Until 0.2.0 the Pro takes no other update.
- `devices/harness-pro/scripts/chief-leave.sh` puts the released Harness and firmware back.

What to try first:

- Tap the light and speak: "What is going on?", "How is Docs doing?". It listens again after each answer, for twenty seconds.
- Do nothing. When an agent needs you, Chief says so. "Yes", "No", or what you want in your own words goes to that agent; "Later" puts
  it off; "Which one is that?" is answered. DECISIONS, a swipe away, has all that wait: a tap on a row brings that one.
- "Tell Docs to use the short title." goes to the agent with that name. Where it is not plain who is meant, Chief asks back.
  "Tell Docs to …" goes as what is to be done. Any other words of theirs go as they were said, and where the agent's own name is
  in them ("Ask Docs how much space it needs."), one fixed line stands behind them: "This is for you, Docs. I said it aloud to
  Chief." (`brain/forYou.ts`): it does not know its name, and had taken them for an order to write to Docs.
- Tap while you talk, and what you said is sent at once. Tap with nothing said, or while it thinks, and it rests. While it speaks, a tap stops it, and it listens.
- "Be quiet." and he is, on all your Pros, for ten minutes, or for as long as you say.
- `harness chief watch` shows what it heard, did and said, and why. Mark there what was wrong: an agent that got what you never
  said is the worst of it. `harness chief forget` has it forget everything, on all your computers.

A test computer needs its own Pro and a relay key in `~/.config/harness/pro-relay.key`
(`{"key":"…","url":"https://…"}`, 0600). `url` is the relay's root, with the voice under `/elevenlabs`, our own model under
`/qwen` and DeepSeek's under `/deepseek/anthropic`; no code holds it, as this repository is public. With no such file Chief asks
through the sign-in, which needs a server that has Chief, and has Qwen4 alone. Without either, Chief says nothing and the log says why once. A test's relay may be `http` on
127.0.0.1 alone. Never commit a key. The decision model needs none: it goes by the sign-in, with a key file too.
