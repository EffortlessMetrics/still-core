// Only the original template code and neutral examples carry the upstream grant.
// Write notices directly to their final paths so the consumer never has a blanket license.
const notices = new Set(["LICENSE", "LICENSE-MIT", "LICENSE-APACHE"]);
export const templateNotice = "# Upstream template notices\n\nThese unchanged notices apply only to reused upstream template code and original neutral examples, under MIT OR Apache-2.0. This grant does not license your replacement content, photographs, branding or independently authored application code. Choose those terms separately. Fonts and dependencies retain their own notices and terms.\n";

export function starterFile(name, bytes, library) {
  if (notices.has(name)) return ["licenses/template/" + name, bytes];
  if (name === "package.json") {
    const application = JSON.parse(bytes);
    application.license = "UNLICENSED";
    application.dependencies["@effortlessmetrics/still"] = library;
    return [name, JSON.stringify(application, null, 2) + "\n"];
  }
  return [name, bytes];
}
