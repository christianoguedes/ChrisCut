import { describe, expect, it } from "vitest";
import { markdown } from "../web/src/ui/markdown.js";

describe("chat markdown", () => {
  it("draws a table with its header, alignment and inline marks", () => {
    const html = markdown(["Script:", "", "| # | Time | Text |", "|---|:---:|---:|", "| 1 | 0–3 s | **AQUI** |", "| 2 | 3–6 s | *nossa casa* |"].join("\n"));
    expect(html).toContain('<div class="md-table"><table>');
    expect(html).toContain("<thead><tr><th>#</th>");
    expect(html).toContain('<th style="text-align:center">Time</th>');
    expect(html).toContain('<td style="text-align:right"><b>AQUI</b></td>');
    expect(html).toContain("<i>nossa casa</i>");
    expect((html.match(/<tr>/g) ?? []).length).toBe(3);
  });

  it("a table right under a line of text, and rows with fewer cells", () => {
    const html = markdown("Here it is:\n| a | b |\n|---|---|\n| 1 |");
    expect(html).toContain("<p>Here it is:</p>");
    expect(html).toContain("<td>1</td><td></td>");
  });

  it("a list right under a line of text is a list, not lines with dashes", () => {
    const html = markdown("**What changed:**\n- one\n- two\n  - nested\n- three");
    expect(html).toBe("<p><b>What changed:</b></p><ul><li>one</li><li>two<ul><li>nested</li></ul></li><li>three</li></ul>");
  });

  it("ordered lists keep their start; text after a list is a new paragraph", () => {
    expect(markdown("3. c\n4. d\n\nend")).toBe('<ol start="3"><li>c</li><li>d</li></ol><p>end</p>');
  });

  it("escapes HTML everywhere, code included, and keeps marks out of code", () => {
    const html = markdown("<b>x</b> `a **b** <c>`\n```html\n<div data-x=\"1\">**no**</div>\n```");
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).toContain("<code>a **b** &lt;c&gt;</code>");
    expect(html).toContain('<pre data-lang="html"><code>&lt;div data-x=&quot;1&quot;&gt;**no**&lt;/div&gt;</code></pre>');
  });

  it("time links: drawn as a.time-link, anything else that starts with # stays text", () => {
    expect(markdown("Em [4,4 s](#t=4.4) e [quadro 132](#f=132)")).toBe(
      '<p>Em <a class="time-link" href="#t=4.4" data-time-link="#t=4.4">4,4 s</a> e <a class="time-link" href="#f=132" data-time-link="#f=132">quadro 132</a></p>',
    );
    expect(markdown("[6 s](#t=6&clip=c_3)")).toBe('<p><a class="time-link" href="#t=6&amp;clip=c_3" data-time-link="#t=6&amp;clip=c_3">6 s</a></p>');
    expect(markdown("[x](#t=abc) [y](#t=1\"onclick=1)")).not.toContain("<a");
  });

  it("links only to http(s); headings, quotes and rules", () => {
    expect(markdown("[ok](https://a.b/c) [no](javascript:alert(1))")).toBe('<p><a href="https://a.b/c" target="_blank" rel="noreferrer">ok</a> [no](javascript:alert(1))</p>');
    expect(markdown("## Title\n> quoted\n\n---")).toBe("<h4>Title</h4><blockquote><p>quoted</p></blockquote><hr>");
  });

  it("an asterisk in a time range or a product is not italic", () => {
    expect(markdown("2 * 3 = 6 and snake_case_name")).toBe("<p>2 * 3 = 6 and snake_case_name</p>");
  });
});
