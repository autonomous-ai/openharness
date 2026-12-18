# passenger-texts

The texts Ravenhobble Buses sends to people who follow a route, a stop or the fares. Every text is in English and in
Welsh, and each passenger gets it in the language they signed up in.

```
npm test
npm run check     # segments of every text; two at most
```

## Who does what

- Idris Vaughan and Sioned Tew draft, in both languages.
- Carys Penhallow (passenger information) reads and approves the final wording in each language. Nothing goes out before.

## Where things are

- `messages/`: one file a text and language
- `src/segments.js`: how many segments a text takes
- [docs/hollinwren.md](docs/hollinwren.md): how a text is sent
