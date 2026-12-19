import sys
from PIL import Image, ImageDraw, ImageFont
root = sys.argv[1]; out = sys.argv[2]
F = lambda n: ImageFont.truetype('/System/Library/Fonts/Supplemental/Arial.ttf', n)
BG = '#1b1b1b'; INK = '#eeeeee'; MUTED = '#9a9a9a'

def grid(title, note, cols, rows, scale, path, cell_note=None):
    """rows: [(label, [file per col or None])]"""
    T = int(720 * scale); pad = 16; lab = 230; head = 120; colh = 40
    W = lab + len(cols) * (T + pad) + pad; H = head + colh + len(rows) * (T + pad) + pad
    im = Image.new('RGB', (W, H), BG); d = ImageDraw.Draw(im)
    d.text((pad, 14), title, fill=INK, font=F(34)); [d.text((pad, 56 + 26 * i), l, fill=MUTED, font=F(22)) for i, l in enumerate(note.split('\n'))]
    for c, name in enumerate(cols):
        d.text((lab + c * (T + pad), head + 4), name, fill=INK, font=F(26))
    for r, (label, files) in enumerate(rows):
        y = head + colh + r * (T + pad)
        yy = y + 6
        for line in label.split('\n'):
            d.text((pad, yy), line, fill=INK if yy == y + 6 else MUTED, font=F(22)); yy += 30
        for c, f in enumerate(files):
            if f is None: continue
            t = Image.open(f'{root}/{f}')
            im.paste(t if scale == 1 else t.resize((T, T), Image.LANCZOS), (lab + c * (T + pad), y))
    im.save(f'{out}/{path}')

S = [('need:short', 'The card\n(Reply, Clarify)'), ('need:one', 'The next card\n(k/N: 2/6)'), ('need:long', 'A long ask'),
     ('need:long:end', 'A long ask,\nscrolled to its end'), ('need:answerin', 'A permission\n(Answer in Orca)'),
     ('need:pane', 'A pane question\n(Tap to open)'), ('need:proceed', 'harness device\nnotify --proceeding'),
     ('need:menu', 'Usage-limit menu'), ('need:offline', 'Not connected'), ('rest:need', 'Over the rest\nscreen (#5553)')]
fn = lambda s: s.replace(':', '-') + '.png'
grid('#5735 · how long ago, on every card', 'Ages: billing-migrate 4m, api-client 12m, deploy-web 59m, harness-cli 3h, dial-ota 1d, the menu 18m.\nWritten by pod_fmt_age, as the Notices list writes an age.',
     ['Today', 'A · on the name\'s line (my pick)', 'B · under the letter'],
     [(lab, [f'today/{fn(s)}', f'a/{fn(s)}', f'b/{fn(s)}']) for s, lab in S], 0.5, '1-cards.png')
L = [('inbox:needs', 'The Notices list\n(Needs you rows)'), ('tabs:notices:needs', 'Home\'s Notices card')]
grid('#5735 · the lists', 'One spot each: the name line\'s right, where the Notices list writes an unread row\'s age.\nA Needs you row says "asks · 4m".',
     ['Today', 'With the age'], [(lab, [f'today/{fn(s)}', f'a/{fn(s)}']) for s, lab in L], 0.5, '2-lists.png')
for spot, name in (('a', 'A · on the name\'s line'), ('b', 'B · under the letter')):
    ages = [('20', 'now'), ('3540', '59m'), ('10800', '3h'), ('86400', 'yesterday: 1d'), ('259200', '3 days: 3d *')]
    rows = [('Longest name\n' + ', '.join(a[1] for a in ages[:3]), [f'cases/{spot}-long-name-{a}.png' for a, _ in ages[:3]]),
            ('Longest name\n1d, 3d *', [f'cases/{spot}-long-name-{a}.png' for a, _ in ages[3:]] + [None]),
            ('Long ask, 59m;\nthe lists', [f'cases/{spot}-long-ask.png', f'cases/{spot}-list-long-name.png', f'cases/{spot}-home-long-name.png'])]
    grid(f'#5735 · the cases that break it · {name}', 'Longest name: 39 B, the most a row carries.\n* Today the daemon caps ageS at 1 day, and the firmware drops a row past it: 3 days shows 1d until both change.',
         ['', '', ''], rows, 0.5, f'3-cases-{spot}.png')
# real size: today, A, B at 1:1, then the name rows enlarged x2
grid('#5735 · real size (720 × 720, 1:1)', 'The Pro\'s panel, pixel for pixel: the next card (2/6, api-client, 12m).',
     ['Today', 'A · on the name\'s line', 'B · under the letter'], [('need:one', ['today/need-one.png', 'a/need-one.png', 'b/need-one.png'])], 1, '4-real-size.png')
crops = [Image.open(f'{root}/{p}/need-one.png').crop((0, 0, 720, 440)).resize((1440, 880), Image.NEAREST) for p in ('today', 'a', 'b')]
im = Image.new('RGB', (1440 + 32, 3 * 940 + 80), BG); d = ImageDraw.Draw(im)
d.text((16, 14), '#5735 · enlarged ×2: the top of the card, to the letter\'s foot', fill=INK, font=F(34))
for i, (c, t) in enumerate(zip(crops, ['Today', 'A · on the name\'s line', 'B · under the letter'])):
    d.text((16, 70 + i * 940), t, fill=INK, font=F(26)); im.paste(c, (16, 110 + i * 940))
im.save(f'{out}/5-enlarged.png')
