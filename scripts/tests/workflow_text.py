"""A workflow's text with its YAML anchors and aliases written out, as GitHub reads it, for the tests that read text."""
import re

MARK = re.compile(r"( *)(- |[\w-]+: )&([\w-]+)(?: (\|))?$")
ALIAS = re.compile(r"( *)(- |[\w-]+: )\*([\w-]+)$")


def plain(text):
    """The text with each `- &name` or `key: &name` block unmarked and each `- *name` or `key: *name` replaced by it. An
    alias stands as deep as its anchor and after it, which is how the workflows write them; any other raises."""
    out, blocks = [], {}

    def write(lines):
        number = 0
        while number < len(lines):
            line, number = lines[number], number + 1
            if mark := MARK.fullmatch(line):
                end = number
                while end < len(lines) and (not lines[end].strip() or lines[end].startswith(mark[1] + " ")):
                    end += 1
                blocks[mark[3]] = (len(mark[1]), mark[4] or "", lines[number:end])
                start(mark[1], mark[2], mark[3])
                number = end
            elif alias := ALIAS.fullmatch(line):
                if alias[3] not in blocks or blocks[alias[3]][0] != len(alias[1]):
                    raise ValueError(f"no anchor before it, as deep: {line.strip()}")
                start(alias[1], alias[2], alias[3])
            else:
                out.append(line)

    def start(indent, head, name):
        _, style, body = blocks[name]
        if head == "- ":
            write([f"{indent}- {body[0].lstrip()}", *body[1:]])
        else:
            write([f"{indent}{head}{style}".rstrip(), *body])

    write(text.split("\n"))
    return "\n".join(out)
