# button-thrift-orders

Online orders for Button Thrift, the charity shop on Wellgate (https://www.buttonthrift.com): customers buy online
and collect in the shop. Who does what: [docs/team.md](docs/team.md).

## Collection texts

When an order is packed, its customer gets a text saying it is ready to collect:

```
npm run texts
```

`scripts/build-texts.js` writes `build/texts.json`, one text per packed order (`src/texts.js`), and
`pingclough send --batch` sends them from our sender name, ButtonThrift. How a sender name is verified, and the
shared number: [docs/pingclough-senders.md](docs/pingclough-senders.md).

## Setup

```
cp .env.sample .env
npm test
```
