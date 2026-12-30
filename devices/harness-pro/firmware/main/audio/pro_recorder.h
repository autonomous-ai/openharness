// The recorder under pro_voice: a 10 ms capture task, a 32 KB PSRAM ring and a lower-priority sender task that
// streams the PCM over the cable (pro_cable_voice_*). It knows nothing of Pod, pro_app or the 600 s / 65 s rules:
// pro_voice.c owns those and drives this through the calls below. Split from pro_voice.c so the state machine can be
// replayed on the host with a fake recorder (test/test_pro_voice_gate.py); the recorder runs on its own threads in
// test/test_pro_recorder.py.
//
// Locking: one spinlock guards the metadata (agent, upload and reply ids, where it stands with the daemon); everything
// else is an atomic.
// Nothing here calls pro_app or takes any lock another module can hold across a call into this file.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// Reserve the ring (PSRAM) and the two tasks, once, at boot. False: no recorder (every start is refused).
bool pro_rec_init(void);

// Begin one utterance: the capture task opens the mic, the sender sends voice.begin and then the PCM. False when
// the recorder is unavailable, a previous utterance is still being finalised or `reply_id` is past 15 B. `reply_id`: the
// card a Reply answers, sent in this utterance's voice.begin alone; NULL or "" for a plain message. `to`: whose line it is on, likewise.
bool pro_rec_start(const char *agent_id, const char *lang, const char *upload_id, const char *reply_id, const char *to);
// On a line of Live they talk on while what they have said is sent: from now on it is another utterance, `upload_id`, for the same agent. The
// microphone stays open, and no sample is lost between the two or in both of them: this one's voice.end goes after its last sample, and the
// next one's voice.begin right behind. False: nothing is recorded just now, or the one before has not gone over yet.
bool pro_rec_next(const char *upload_id);
bool pro_rec_turns(void);       // ... and the capture task has not come to it: what is heard is still the last one's
// Finish normally: stop capturing, drain the ring, send voice.end.
void pro_rec_stop(void);
// Discard it. quiet=true: the cable is dead, send nothing (otherwise voice.abort goes out).
void pro_rec_abort(bool quiet);
// Discard the utterance `upload_id` names and tell the daemon once, from the sender task: its own voice.abort before
// it decides end or abort, one voice.abort "discarded" after voice.end. Nothing for "", another upload, or one already
// closed: an abort naming no upload would cancel whatever the daemon has open.
void pro_rec_cancel(const char *upload_id);

bool pro_rec_active(void);      // an utterance is recording or still being finalised
bool pro_rec_recording(void);   // the mic is (being) captured; false once the clip is only being sent
bool pro_rec_mic_tried(void);   // the capture task has finished its attempt to open the mic (it worked or failed)
bool pro_rec_heard(void);       // it was loud for 320 ms, as a voice is and an office too: the Max's Talk. Never used to discard audio
bool pro_rec_voice(void);       // a voice was in it, by its hum: what a talk with Chief goes by
bool pro_rec_speaking(void);  // sustained mic activity, independent of the meter's decay
void pro_rec_word(void);      // the computer made out a word in it: from here on `speaking` is that voice, in a loud room too
unsigned pro_rec_since(void);     // were a word made out now, how many ms ago its voice was heard last; 500 at the most
unsigned pro_rec_level(void);     // how loud the voice is whose words were made out in it, 0 none
void pro_rec_person(unsigned level);   // how loud they are by all that is known, 0 not known
unsigned pro_rec_near(void);      // how many ms ago a voice as near as theirs was heard last; 500 at the most
unsigned pro_rec_loudness(void);   // 0..100, how far it is over the room: there at once, and gone within a fifth of a second
uint32_t pro_rec_envelope(void);   // the microphone's envelope, peak to peak of 16-bit PCM: the Max's wave (#5448)
                                   // and its Talk's speech count for the silence rule (#5912)
