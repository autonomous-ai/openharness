"""A workflow's text with its YAML anchors and aliases written out, as GitHub reads it, for the tests that read text."""
import re

MARK = re.compile(r"( *)(- |[\w-]+: )&([\w-]+)(?: (\|))?$")
ALIAS = re.compile(r"( *)(- |[\w-]+: )\*([\w-]+)$")
SCRIPT = re.compile(r"( *(?:- )*)[\w-]+: [|>][-+\d]*$")


def plain(text):
    """The text with each `- &name` or `key: &name` block unmarked and each `- *name` or `key: *name` replaced by it. An
    alias stands as deep as its anchor and after it, which is how the workflows write them; any other raises, as does a
    name used twice or a block whose lines aren't deeper than its key. A script's own lines are left alone."""
    out, blocks = [], {}

    def block_end(lines, number, depth):
        """After the block's last line: a comment ends it at no depth."""
        end = number
        for at in range(number, len(lines)):
            if lines[at].startswith(" " * depth) and lines[at].strip():
                end = at + 1
            elif lines[at].strip() and not lines[at].lstrip().startswith("#"):
                break
        return end

    def write(lines):
        number = 0
        while number < len(lines):
            line, number = lines[number], number + 1
            if mark := MARK.fullmatch(line):
                end = block_end(lines, number, len(mark[1]) + 1)
                block = (len(mark[1]), mark[4] or "", lines[number:end])
                if all(re.match(r" *(#|$)", held) for held in block[2]) or blocks.setdefault(mark[3], block) != block:
                    raise ValueError(f"no block of its own: {line.strip()}")
                start(mark[1], mark[2], mark[3])
                number = end
            elif alias := ALIAS.fullmatch(line):
                if alias[3] not in blocks or blocks[alias[3]][0] != len(alias[1]):
                    raise ValueError(f"no anchor before it, as deep: {line.strip()}")
                start(alias[1], alias[2], alias[3])
            else:
                out.append(line)
                if script := SCRIPT.fullmatch(line):
                    end = block_end(lines, number, len(script[1]) + 1)
                    out.extend(lines[number:end])
                    number = end

    def start(indent, head, name):
        _, style, body = blocks[name]
        if head == "- ":
            write([f"{indent}- {body[0].lstrip()}", *body[1:]])
        else:
            write([f"{indent}{head}{style}".rstrip(), *body])

    write(text.split("\n"))
    return "\n".join(out)
