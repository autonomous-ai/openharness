"""The round shows no Notices list (#4940): the INBOX view, its paging, its door from the cable and the scene receipt
that read a notice once its page was presented are gone from the source. Notices are still filed; only their list went.
"""
from pathlib import Path
import re

here = Path(__file__).resolve().parent
fw = here.parent
native = fw / 'main/ui/habitat'


def code(path):
    # Identifiers only: a comment may still say what went.
    text = path.read_text()
    text = re.sub(r'/\*.*?\*/', ' ', text, flags=re.S)
    return re.sub(r'//[^\n]*', '', text)


def left(path, names):
    text = code(path)
    return [name for name in names if re.search(r'\b' + name + r'\b', text)]


# A_NOTICE as a whole word: A_NOTICE_READ, the read receipt ui_notif_seen still sends, stays.
gone = ['INBOX', 'A_NOTICE', 'inbox_carousel', 'notice_frame', 'opening_notice', 'needs_news', 'render_focus_inbox',
        'notice_turn', 'ui_notif_open', 'habitat_scene_receipt', 'habitat_scene_presented']
found = {
    'ui_habitat.c': left(native / 'ui_habitat.c', gone),
    'runtime.h': left(native / 'runtime.h', ['habitat_scene_receipt', 'habitat_scene_presented']),
    'display_habitat.c': left(native / 'display_habitat.c', ['habitat_scene_receipt', 'habitat_scene_presented']),
    'ui_screens.h': left(fw / 'main/ui/ui_screens.h', ['ui_notif_open']),
}
assert not any(found.values()), {path: names for path, names in found.items() if names}
print('no inbox: the Notices list, its paging, its cable door and its scene receipt are gone PASS')
