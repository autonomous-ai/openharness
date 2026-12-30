#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use crate::testing::Fake;
    use crate::types::Output;
    use serde_json::{Value, json};
    #[cfg(unix)]
    use std::fs;

    const URL: &str = "https://models.example";
    const MODEL: &str = "their-talk";
    const KEY: &str = "sk-made-up-0123456789";
    #[cfg(unix)]
    const SHORT: Duration = Duration::from_millis(300);
    const MODELS: &str = r#"{"talk":{"own":false},"ideas":{"own":false},"think":{"own":false}}"#;

    /// What the webview sent, as Tauri reads it; None where it refuses it.
    fn asked(value: Value) -> Option<Ask> {
        serde_json::from_value(value).ok()
    }

    fn fields(key: Option<&str>) -> Value {
        match key {
            Some(key) => json!({ "url": URL, "model": MODEL, "key": key }),
            None => json!({ "url": URL, "model": MODEL }),
        }
    }

    /// The arguments and the stdin line, as JSON, of an ask from this JSON; None where nothing runs.
    fn planned(value: Value) -> Option<(Vec<&'static str>, Option<Value>)> {
        let (args, line) = plan(&asked(value)?)?;
        Some((args, line.map(|line| serde_json::from_str(&line).unwrap())))
    }

    fn ended(code: i32, stdout: &str) -> Output {
        Output { code: Some(code), stdout: format!("{stdout}\n"), ..Output::default() }
    }

    /// The JSON the webview gets for this answer.
    fn sent(answer: Answer) -> Value {
        serde_json::to_value(answer).unwrap()
    }

    #[test]
    fn the_window_names_a_verb_and_a_mind_from_fixed_lists() {
        for verb in ["test", "set"] {
            for mind in ["talk", "ideas", "think"] {
                assert!(asked(json!({ "verb": verb, "mind": mind, "fields": fields(Some(KEY)) })).is_some());
            }
        }
        assert!(asked(json!({ "verb": "read" })).is_some());
        assert!(asked(json!({ "verb": "clear", "mind": "think" })).is_some());
        let refused = [
            json!({ "verb": "rm" }),
            json!({ "verb": "Read" }),
            json!({ "verb": "read --json" }),
            json!({ "verb": ["read"] }),
            json!({ "verb": 1 }),
            json!({}),
            json!({ "verb": "clear", "mind": "all" }),
            json!({ "verb": "clear", "mind": "talk --help" }),
            json!({ "verb": "clear", "mind": "Talk" }),
            json!({ "verb": "read", "args": ["chief"] }),
            json!({ "verb": "test", "mind": "talk", "fields": { "url": URL, "model": MODEL, "keys": KEY } }),
            json!({ "verb": "test", "mind": "talk", "fields": { "url": URL, "model": MODEL, "key": 7 } }),
            json!({ "verb": "test", "mind": "talk", "fields": { "url": URL } }),
        ];
        for value in refused {
            assert!(asked(value.clone()).is_none(), "{value}");
        }
    }

    #[test]
    fn each_ask_runs_its_fixed_arguments_and_the_fields_go_to_stdin() {
        assert_eq!(planned(json!({ "verb": "read" })), Some((vec!["chief", "model"], None)));
        assert_eq!(
            planned(json!({ "verb": "clear", "mind": "talk" })),
            Some((vec!["chief", "model", "clear", "talk"], None))
        );
        assert_eq!(
            planned(json!({ "verb": "test", "mind": "ideas", "fields": fields(Some(KEY)) })),
            Some((vec!["chief", "model", "test", "ideas"], Some(fields(Some(KEY)))))
        );
        // No key: the CLI takes the one saved for that same address.
        assert_eq!(
            planned(json!({ "verb": "set", "mind": "think", "fields": fields(None) })),
            Some((vec!["chief", "model", "set", "think"], Some(fields(None))))
        );
        // An ask that does not fit its verb runs nothing.
        let unfit = [
            json!({ "verb": "read", "mind": "talk" }),
            json!({ "verb": "read", "fields": fields(Some(KEY)) }),
            json!({ "verb": "test", "fields": fields(Some(KEY)) }),
            json!({ "verb": "set", "mind": "talk" }),
            json!({ "verb": "clear" }),
            json!({ "verb": "clear", "mind": "talk", "fields": fields(Some(KEY)) }),
        ];
        for value in unfit {
            assert_eq!(planned(value.clone()), None, "{value}");
        }
    }

    #[test]
    fn fields_past_their_bounds_are_refused() {
        let with = |url: String, model: String, key: String| {
            planned(json!({ "verb": "test", "mind": "talk", "fields": { "url": url, "model": model, "key": key } }))
        };
        let url = |len: usize| format!("{URL}/{}", "a".repeat(len - URL.len() - 1));
        let (model, key) = (|len: usize| "m".repeat(len), |len: usize| "k".repeat(len));
        assert!(with(url(512), model(200), key(1024)).is_some());
        assert_eq!(with(url(513), model(200), key(1024)), None);
        assert_eq!(with(url(512), model(201), key(1024)), None);
        assert_eq!(with(url(512), model(200), key(1025)), None);
    }

    #[test]
    fn the_answer_reaches_the_window_in_a_fixed_shape() {
        let read = |stdout: &str| sent(parse(Verb::Read, &ended(0, stdout)));
        let line = json!({
            "talk": { "own": true, "url": URL, "model": MODEL, "key": true, "state": "down", "keyText": KEY },
            "ideas": { "own": false, "url": URL },
            "think": { "own": true, "url": URL, "model": MODEL, "key": false, "state": "waiting" },
            "extra": 1
        });
        assert_eq!(
            read(&line.to_string()),
            json!({
                "talk": { "own": true, "url": URL, "model": MODEL, "key": true, "state": "down" },
                "ideas": { "own": false },
                "think": { "own": true, "url": URL, "model": MODEL, "key": false, "state": "waiting" }
            })
        );
        // A newer CLI's state is none the window knows: the row shows none.
        let later = json!({
            "talk": { "own": true, "url": URL, "model": MODEL, "key": true, "state": "later" },
            "ideas": { "own": false },
            "think": { "own": false }
        });
        assert_eq!(read(&later.to_string())["talk"], json!({ "own": true, "url": URL, "model": MODEL, "key": true }));
        let signed_out = sent(parse(Verb::Read, &ended(1, r#"{"error":"signed out"}"#)));
        assert_eq!(signed_out, json!({ "error": "signed out" }));

        let done = |verb: Verb, code: i32, stdout: &str| sent(parse(verb, &ended(code, stdout)));
        for word in ["passed", "https", "unreachable", "key", "model", "format"] {
            let line = json!({ "test": word }).to_string();
            assert_eq!(done(Verb::Test, i32::from(word != "passed"), &line), json!({ "test": word }));
        }
        assert_eq!(done(Verb::Set, 1, r#"{"test":"key"}"#), json!({ "test": "key" }));
        assert_eq!(
            done(Verb::Set, 1, r#"{"test":"passed","saved":false,"why":"Harness is not running here"}"#),
            json!({ "test": "passed", "saved": false })
        );
        assert_eq!(done(Verb::Set, 0, r#"{"test":"passed","saved":true}"#), json!({ "test": "passed", "saved": true }));
        assert_eq!(done(Verb::Clear, 0, r#"{"saved":true}"#), json!({ "saved": true }));
    }

    #[test]
    fn what_is_no_answer() {
        let no_answer = json!({ "error": "no answer" });
        let too_long = format!("{URL}/{}", "a".repeat(512 - URL.len()));
        let reads = [
            ended(2, "Usage: harness chief model"),
            ended(0, ""),
            ended(0, "[1]"),
            ended(0, r#"{"talk":{"own":false},"ideas":{"own":false}}"#),
            // An own model with no word of its key.
            ended(0, &json!({ "talk": { "own": true, "url": URL, "model": MODEL }, "ideas": {}, "think": {} }).to_string()),
            ended(0, r#"{"talk":{"own":"yes"},"ideas":{"own":false},"think":{"own":false}}"#),
            ended(
                0,
                &json!({ "talk": { "own": true, "url": too_long, "model": MODEL, "key": true }, "ideas": { "own": false },
                         "think": { "own": false } })
                .to_string(),
            ),
            ended(1, r#"{"error":"something else"}"#),
            Output { code: None, stdout: format!("{MODELS}\n"), ..Output::default() },
            Output { timed_out: true, ..ended(0, MODELS) },
        ];
        for output in &reads {
            assert_eq!(sent(parse(Verb::Read, output)), no_answer, "{output:?}");
        }
        for (verb, stdout) in [
            (Verb::Test, r#"{"test":"maybe"}"#),
            (Verb::Test, r#"{"saved":true}"#),
            (Verb::Set, r#"{"saved":true}"#),
            (Verb::Clear, r#"{"test":"passed"}"#),
            (Verb::Clear, r#"{"saved":"yes"}"#),
        ] {
            assert_eq!(sent(parse(verb, &ended(0, stdout))), no_answer, "{verb:?} {stdout}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_cli_runs_with_fixed_arguments_alone() {
        let fake = Fake::new();
        fake.script("chief model", &[MODELS]);
        fake.script("chief model test talk", &["@record", r#"{"test":"passed"}"#]);
        fake.script("chief model set ideas", &["@record", r#"{"test":"passed","saved":true}"#]);
        fake.script("chief model clear think", &[r#"{"saved":true}"#]);
        let (cli, log) = (fake.cli(), fake.log());
        let asks = [
            json!({ "verb": "read" }),
            json!({ "verb": "test", "mind": "talk", "fields": fields(Some(KEY)) }),
            json!({ "verb": "set", "mind": "ideas", "fields": fields(None) }),
            json!({ "verb": "clear", "mind": "think" }),
        ];
        let answers: Vec<Value> = asks.map(|value| sent(ask(&cli, &*log, &asked(value).unwrap()))).into();
        assert_eq!(
            answers,
            [
                serde_json::from_str::<Value>(MODELS).unwrap(),
                json!({ "test": "passed" }),
                json!({ "test": "passed", "saved": true }),
                json!({ "saved": true })
            ]
        );
        assert_eq!(
            fake.calls(),
            ["chief model", "chief model test talk", "chief model set ideas", "chief model clear think"]
        );
        assert_eq!(
            log.lines(),
            ["chief models: read", "chief models: test", "chief models: set", "chief models: clear"]
        );
    }

    /// The key goes to the CLI's stdin and nowhere else: in no argument, and in no log line, even where the CLI prints
    /// it on stderr and fails.
    #[cfg(unix)]
    #[test]
    fn the_key_reaches_stdin_alone() {
        let fake = Fake::new();
        let echo = format!("@err {KEY} {URL} {MODEL}");
        fake.script("chief model set talk", &["@record", &echo, r#"{"test":"passed","saved":false}"#, "@exit 1"]);
        let set = asked(json!({ "verb": "set", "mind": "talk", "fields": fields(Some(KEY)) })).unwrap();
        assert_eq!(sent(ask(&fake.cli(), &*fake.log(), &set)), json!({ "test": "passed", "saved": false }));
        let stdin: Vec<Value> = fake.stdin().iter().map(|line| serde_json::from_str(line).unwrap()).collect();
        assert_eq!(stdin, [fields(Some(KEY))]);
        assert_eq!(fake.calls(), ["chief model set talk"]);
        assert_eq!(fake.log().lines(), ["chief models: set"]);
    }

    #[cfg(unix)]
    #[test]
    fn an_ask_that_runs_nothing_says_so() {
        let fake = Fake::new();
        let unfit = asked(json!({ "verb": "clear" })).unwrap();
        assert_eq!(sent(ask(&fake.cli(), &*fake.log(), &unfit)), json!({ "error": "refused" }));
        assert!(fake.calls().is_empty());
        assert_eq!(fake.log().lines(), ["chief models: refused"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_run_that_does_not_answer() {
        let test = asked(json!({ "verb": "test", "mind": "talk", "fields": fields(Some(KEY)) })).unwrap();
        let fake = Fake::new();
        fake.script("chief model test talk", &["@hang"]);
        assert_eq!(sent(ask_within(&fake.cli(), &*fake.log(), &test, SHORT)), json!({ "error": "no answer" }));
        assert_eq!(fake.log().lines(), ["chief models: test: timed out"]);

        let fake = Fake::new();
        fake.script("chief model test talk", &["Usage: harness chief model", "@exit 2"]);
        assert_eq!(sent(ask(&fake.cli(), &*fake.log(), &test)), json!({ "error": "no answer" }));
        assert_eq!(fake.log().lines(), ["chief models: test: no answer"]);

        let fake = Fake::new();
        let cli = fake.cli();
        fs::remove_file(fake.program()).unwrap();
        assert_eq!(sent(ask(&cli, &*fake.log(), &test)), json!({ "error": "no answer" }));
        assert_eq!(fake.log().lines(), ["chief models: test: could not start"]);
    }
}
