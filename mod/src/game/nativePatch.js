// Shadow inherited methods on the requested instance/prototype only. A later
// override by the game or another mod must survive our cleanup.
export function patchMethod(target, key, wrap, field = 'value') {
  if (!target) return;
  const own = Object.getOwnPropertyDescriptor(target, key);
  let descriptor = own;
  for (let proto = target; !descriptor && (proto = Object.getPrototypeOf(proto));) {
    descriptor = Object.getOwnPropertyDescriptor(proto, key);
  }
  if (typeof descriptor?.[field] !== 'function' || (!own && !Object.isExtensible(target))) return;
  if (field === 'get' ? own && !own.configurable : !descriptor.writable) return;
  const method = wrap(descriptor[field]);
  Object.defineProperty(target, key, { ...descriptor, [field]: method, configurable: !own || own.configurable });
  return () => {
    if (Object.getOwnPropertyDescriptor(target, key)?.[field] !== method) return;
    if (own) Object.defineProperty(target, key, own);
    else delete target[key];
  };
}

// Roll back a partial install and always try every restoration, in reverse order.
export function patchMethods(install) {
  const undo = [];
  function restore() {
    let failure;
    while (undo.length) {
      try { undo.pop()(); } catch (e) { failure ??= e; }
    }
    if (failure) throw failure;
  }
  try {
    install((target, key, wrap, field) => {
      const off = patchMethod(target, key, wrap, field);
      if (off) undo.push(off);
      return !!off;
    });
  } catch (e) {
    restore();
    throw e;
  }
  if (undo.length) return restore;
}
