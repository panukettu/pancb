import { dlopen, FFIType, type Pointer } from "bun:ffi";

const LIBOBJC = "/usr/lib/libobjc.A.dylib";
const runtime = dlopen(LIBOBJC, {
  objc_getClass: { args: ["ptr"], returns: "ptr" },
  sel_registerName: { args: ["ptr"], returns: "ptr" },
  object_getClass: { args: ["ptr"], returns: "ptr" },
  class_getInstanceVariable: { args: ["ptr", "ptr"], returns: "ptr" },
  object_getIvar: { args: ["ptr", "ptr"], returns: "ptr" },
  objc_autoreleasePoolPush: { args: [], returns: "ptr" },
  objc_autoreleasePoolPop: { args: ["ptr"], returns: "void" },
} as const).symbols;

type Id = Pointer | bigint | null;
export type Arg = { bool: boolean } | { id: Id } | { string: string };

// Bun needs a separate binding for each objc_msgSend signature.
function message<const Args extends FFIType[], Result extends FFIType>(
  args: Args,
  returns: Result,
) {
  return dlopen(LIBOBJC, {
    objc_msgSend: { args: [FFIType.ptr, FFIType.ptr, ...args], returns },
  } as const).symbols.objc_msgSend;
}

export const send = {
  id: message([], FFIType.ptr),
  idWithId: message([FFIType.ptr], FFIType.ptr),
  idWithIndex: message([FFIType.u64], FFIType.ptr),
  index: message([], FFIType.u64_fast),
  cstring: message([], FFIType.cstring),
  bool: message([], FFIType.bool),
  boolWithId: message([FFIType.ptr], FFIType.bool),
  void: message([], FFIType.void),
  voidWithId: message([FFIType.ptr], FFIType.void),
  voidWithPtrIndex: message([FFIType.ptr, FFIType.i64], FFIType.void),
  voidWithSelIdBool: message([FFIType.ptr, FFIType.ptr, FFIType.bool], FFIType.void),
  voidWithBoolId: message([FFIType.bool, FFIType.ptr], FFIType.void),
};

const classes = new Map<string, NonNullable<Id>>();
const selectors = new Map<string, NonNullable<Id>>();

function cString(value: string) {
  return Buffer.from(`${value}\0`);
}

export function cls(name: string): Id {
  const found = classes.get(name) ?? runtime.objc_getClass(cString(name));
  if (found !== null) {
    classes.set(name, found);
  }
  return found;
}

export function sel(name: string): Id {
  const found = selectors.get(name) ?? runtime.sel_registerName(cString(name));
  if (found !== null) {
    selectors.set(name, found);
  }
  return found;
}

export function ivar(object: Id, name: string): Id {
  if (object === null) {
    return null;
  }
  const variable = runtime.class_getInstanceVariable(
    runtime.object_getClass(object),
    cString(name),
  );
  return variable === null ? null : runtime.object_getIvar(object, variable);
}

export function isKindOf(object: Id, className: string) {
  return object !== null && send.boolWithId(object, sel("isKindOfClass:"), cls(className));
}

export function responds(object: Id, selector: string) {
  return object !== null && send.boolWithId(object, sel("respondsToSelector:"), sel(selector));
}

export function text(nsString: Id): string {
  return send.cstring(nsString, sel("UTF8String"))?.toString() ?? "";
}

export function withPool<T>(body: () => T): T {
  const pool = runtime.objc_autoreleasePoolPush();
  try {
    return body();
  } finally {
    runtime.objc_autoreleasePoolPop(pool);
  }
}

function argBuffer(arg: Arg) {
  if ("bool" in arg) {
    return new Uint8Array([Number(arg.bool)]);
  }
  const id =
    "string" in arg
      ? send.idWithId(cls("NSString"), sel("stringWithUTF8String:"), cString(arg.string))
      : arg.id;
  return new BigUint64Array([BigInt(id ?? 0)]);
}

export function createInvocation(target: NonNullable<Id>, selector: string, args: Arg[]) {
  const method = sel(selector);
  const signature = send.idWithId(target, sel("methodSignatureForSelector:"), method);
  if (signature === null) {
    throw new Error(`No method ${selector}`);
  }
  const invocation = send.idWithId(
    cls("NSInvocation"),
    sel("invocationWithMethodSignature:"),
    signature,
  );
  if (invocation === null) {
    throw new Error(`Could not build an invocation for ${selector}`);
  }
  send.voidWithId(invocation, sel("setTarget:"), target);
  send.voidWithId(invocation, sel("setSelector:"), method);
  setArguments(invocation, args);
  return invocation;
}

function setArguments(invocation: NonNullable<Id>, args: Arg[]) {
  for (const [index, arg] of args.entries()) {
    send.voidWithPtrIndex(invocation, sel("setArgument:atIndex:"), argBuffer(arg), index + 2);
  }
  send.void(invocation, sel("retainArguments"));
}

export function onMainThread(
  target: NonNullable<Id>,
  selector: string,
  args: Arg[] = [],
  returnsObject = false,
): Id {
  const invocation = createInvocation(target, selector, args);
  send.voidWithSelIdBool(
    invocation,
    sel("performSelectorOnMainThread:withObject:waitUntilDone:"),
    sel("invoke"),
    null,
    true,
  );
  if (!returnsObject) {
    return null;
  }
  const result = new BigUint64Array(1);
  send.voidWithId(invocation, sel("getReturnValue:"), result);
  return result[0] || null;
}
