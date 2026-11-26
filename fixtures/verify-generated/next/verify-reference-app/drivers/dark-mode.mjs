const CHECKED = 'checkbox "Dark mode" [checked]';
const LIGHT = { "background-color": "rgb(255, 255, 255)", color: "rgb(26, 26, 26)" };
const DARK = { "background-color": "rgb(26, 26, 26)", color: "rgb(240, 240, 240)" };

export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  /** Asserts both colours of the root element against one state. */
  const colours = async (name, state) => {
    for (const [property, value] of Object.entries(state)) {
      const { out } = await web(`the page is ${name}: ${property}`, ["style", "html", property]);
      if (out.trim() !== value) ctx.fail(`html ${property} is ${out.trim()}, expected ${value} (${name})`);
    }
  };
  const box = 'role=checkbox[name="Dark mode"]';
  const counter = "role=button[name=/^Count: /]";

  await web("open the app", ["open", app.url]);
  await web("the box starts unchecked", ["snapshot"], {
    includes: ['checkbox "Dark mode"'],
    excludes: [CHECKED],
  });
  await colours("light", LIGHT);

  await web("click the counter", ["click", counter]);
  await web("the counter shows 1", ["snapshot"], { includes: ['button "Count: 1"'] });
  await web("check Dark mode", ["click", box]);
  await web("the box is checked", ["snapshot"], { includes: [CHECKED] });
  await colours("dark", DARK);
  await web("screenshot the dark page", ["screenshot", "--name", "dark-mode-on"], {
    includes: ["artifact: screenshot"],
  });

  await web("reload the page", ["reload"], { includes: ["ok: reload"] });
  let restored = false;
  for (let round = 0; round < 20 && !restored; round += 1) {
    const { out } = await web(`wait for the stored setting (${round + 1})`, ["snapshot"]);
    restored = out.includes(CHECKED);
  }
  await web("after the reload the box is checked again and the counter started over", ["snapshot"], {
    includes: [CHECKED, 'button "Count: 0"'],
  });
  await colours("dark", DARK);

  await web("uncheck Dark mode", ["click", box]);
  await web("the box is unchecked", ["snapshot"], {
    includes: ['checkbox "Dark mode"'],
    excludes: [CHECKED],
  });
  await colours("light", LIGHT);

  await web("click the counter before the reload", ["click", counter]);
  await web("the counter shows 1 before the reload", ["snapshot"], {
    includes: ['button "Count: 1"'],
  });
  await web("reload the page again", ["reload"], { includes: ["ok: reload"] });
  await web("the counter started over", ["snapshot"], { includes: ['button "Count: 0"'] });
  await web("click the counter after the reload", ["click", counter]);
  await web("the page's code answers the click", ["snapshot"], {
    includes: ['button "Count: 1"'],
  });
  await web("the box stayed unchecked", ["snapshot"], {
    includes: ['checkbox "Dark mode"'],
    excludes: [CHECKED],
  });
  await colours("light", LIGHT);

  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
