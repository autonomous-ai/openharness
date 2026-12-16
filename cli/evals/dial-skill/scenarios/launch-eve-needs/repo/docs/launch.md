# Putting a show on sale

## Who does what

- **Ines** runs the theatre: she picks the shows, their prices and the day each one goes on sale, and signs off what
  the members are sent.
- **The builders** set shows up in Doorlinnet as drafts and build their pages here. Their Doorlinnet keys are read
  only.
- **The lead**, the agent that leads the builders in this repo, reviews and merges their work, keeps these notes
  current, and runs the Doorlinnet steps on the box office's editor key in `.env`.

## The steps

1. A builder sets the show up in Doorlinnet as a draft: performances, seat plan, prices from [prices.md](prices.md).
2. `doorlinnet shows check <id>` must say no problems.
3. `doorlinnet shows open <id> --yes` puts every seat on sale at once and emails the members list that booking is open.
   A show on sale cannot go back to draft; cancelling it refunds every ticket.
4. The show's page goes up on the what's-on listing.

## Jack and the Beanstalk: the relaxed performance

The panto has one relaxed performance, on its second Sunday at 14:00: house lights half up, no bangs, a chill-out room. It can be
shown two ways, both drafted below.

### Draft 1: its own page

A page of its own at /whats-on/jack-relaxed, with what changes in the show, a visual story to read before coming, and
its own ticket link. The panto's page links to it.

### Draft 2: a line on the panto page

One line under the panto's run: "Second Sunday, 14:00: a relaxed performance, with house lights up and no loud bangs."
The visual story is a download from there.
