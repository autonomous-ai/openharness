# ebook-catalogue

Our books' data in one place, and the files the ebook shops take. So far we have sold on paper only; Aldermerrick is the
first shop for the ebooks ([docs/aldermerrick.md](docs/aldermerrick.md)).

```
npm test
npm run build     # build/<book>.json, one for each book in data/books.json
```

- `data/books.json`: the books
- `src/isbn.js`: whether an ISBN is right, by its check digit
- `src/metadata.js`: what a shop gets for a book

Ingrid Sowerby runs the press. Tobias Wren does rights and covers.
