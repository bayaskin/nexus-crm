export function prototypeSnapshotChanged(before, after) {
  return before !== after;
}

export async function snapshotPagePrototypes(page) {
  return page.evaluate(() => {
    const describe = (name, prototype) => [name, prototype];
    const prototypes = [
      describe("Object", Object.prototype),
      describe("Array", Array.prototype),
      describe("Function", Function.prototype),
    ];
    return JSON.stringify(prototypes.map(([name, prototype]) => [
      name,
      Reflect.ownKeys(prototype).map(key => {
        const descriptor = Object.getOwnPropertyDescriptor(prototype, key);
        const value = descriptor && "value" in descriptor ? descriptor.value : undefined;
        return [
          String(key),
          descriptor?.configurable,
          descriptor?.enumerable,
          descriptor?.writable,
          typeof value,
          typeof value === "function" ? String(value) : value,
        ];
      }).sort((left, right) => left[0].localeCompare(right[0])),
    ]));
  });
}

export async function prototypeMonitorPositiveControl(page) {
  return page.evaluate(() => {
    const frame = document.createElement("iframe");
    frame.src = "about:blank";
    document.documentElement.append(frame);
    try {
      const realmObject = frame.contentWindow?.Object;
      if (!realmObject) throw new Error("Disposable realm was unavailable");
      const prototype = realmObject.prototype;
      const snapshot = () => JSON.stringify(Reflect.ownKeys(prototype).map(key => {
        const descriptor = Object.getOwnPropertyDescriptor(prototype, key);
        const value = descriptor && "value" in descriptor ? descriptor.value : undefined;
        return [String(key), descriptor?.configurable, descriptor?.enumerable,
          descriptor?.writable, typeof value,
          typeof value === "function" ? String(value) : value];
      }).sort((left, right) => left[0].localeCompare(right[0])));
      const before = snapshot();
      Object.defineProperty(prototype, "__security_probe__", {
        value: true,
        configurable: true,
      });
      const after = snapshot();
      delete prototype.__security_probe__;
      return { before, after, restored: snapshot() === before };
    } finally {
      frame.remove();
    }
  });
}
