type TypeNode =
  | { kind: 'primitive'; type: 'string' | 'number' | 'boolean' | 'null' | 'undefined' }
  | { kind: 'never' }
  | { kind: 'array'; element: TypeNode }
  | { kind: 'object'; fields: Map<string, FieldInfo> }
  | { kind: 'union'; members: TypeNode[] };

interface FieldInfo {
  node: TypeNode;
  optional: boolean;
}

function sanitizeTypePart(raw: string): string {
  const clean = raw
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
  return clean || 'AnonymousType';
}

function sanitizeRootTypeName(name: string): string {
  const clean = sanitizeTypePart(name);
  return /^[0-9]/.test(clean) ? `T${clean}` : clean;
}

function sanitizePropKey(key: string): string {
  if (/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key)) {
    return key;
  }
  return JSON.stringify(key);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function flattenUnion(node: TypeNode): TypeNode[] {
  return node.kind === 'union' ? node.members.flatMap(flattenUnion) : [node];
}

/**
 * Merges two inferred type nodes so arrays of heterogeneous or partial objects
 * produce accurate optional fields, unions, and merged nested shapes.
 */
function mergeTypeNodes(a: TypeNode, b: TypeNode): TypeNode {
  if (a.kind === 'never') return b;
  if (b.kind === 'never') return a;

  if (a.kind === 'primitive' && b.kind === 'primitive' && a.type === b.type) {
    return a;
  }

  if (a.kind === 'array' && b.kind === 'array') {
    return {
      kind: 'array',
      element: mergeTypeNodes(a.element, b.element),
    };
  }

  if (a.kind === 'object' && b.kind === 'object') {
    const mergedFields = new Map<string, FieldInfo>();

    for (const [key, fieldA] of a.fields.entries()) {
      const fieldB = b.fields.get(key);
      if (fieldB) {
        mergedFields.set(key, {
          node: mergeTypeNodes(fieldA.node, fieldB.node),
          optional: fieldA.optional || fieldB.optional,
        });
      } else {
        mergedFields.set(key, {
          node: fieldA.node,
          optional: true,
        });
      }
    }

    for (const [key, fieldB] of b.fields.entries()) {
      if (!a.fields.has(key)) {
        mergedFields.set(key, {
          node: fieldB.node,
          optional: true,
        });
      }
    }

    return { kind: 'object', fields: mergedFields };
  }

  const rawMembers = [...flattenUnion(a), ...flattenUnion(b)];
  const mergedMembers: TypeNode[] = [];

  for (const candidate of rawMembers) {
    if (candidate.kind === 'never') continue;

    if (candidate.kind === 'object') {
      const idx = mergedMembers.findIndex((m) => m.kind === 'object');
      if (idx !== -1) {
        mergedMembers[idx] = mergeTypeNodes(mergedMembers[idx], candidate);
        continue;
      }
    } else if (candidate.kind === 'array') {
      const idx = mergedMembers.findIndex((m) => m.kind === 'array');
      if (idx !== -1) {
        mergedMembers[idx] = mergeTypeNodes(mergedMembers[idx], candidate);
        continue;
      }
    } else if (candidate.kind === 'primitive') {
      const exists = mergedMembers.some(
        (m) => m.kind === 'primitive' && m.type === candidate.type
      );
      if (exists) continue;
    }

    mergedMembers.push(candidate);
  }

  if (mergedMembers.length === 0) return { kind: 'never' };
  if (mergedMembers.length === 1) return mergedMembers[0];
  return { kind: 'union', members: mergedMembers };
}

function inferTypeNode(value: unknown): TypeNode {
  if (value === null) return { kind: 'primitive', type: 'null' };
  if (value === undefined) return { kind: 'primitive', type: 'undefined' };

  if (typeof value === 'string') return { kind: 'primitive', type: 'string' };
  if (typeof value === 'number') return { kind: 'primitive', type: 'number' };
  if (typeof value === 'boolean') return { kind: 'primitive', type: 'boolean' };

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return { kind: 'array', element: { kind: 'never' } };
    }
    let elementNode = inferTypeNode(value[0]);
    for (let i = 1; i < value.length; i++) {
      elementNode = mergeTypeNodes(elementNode, inferTypeNode(value[i]));
    }
    return { kind: 'array', element: elementNode };
  }

  if (isPlainObject(value)) {
    const fields = new Map<string, FieldInfo>();
    for (const [key, val] of Object.entries(value)) {
      fields.set(key, {
        node: inferTypeNode(val),
        optional: false,
      });
    }
    return { kind: 'object', fields };
  }

  return { kind: 'primitive', type: 'undefined' };
}

/**
 * Generates TypeScript interface definitions from a JSON string or object.
 */
export function jsonToTypeScript(
  jsonInput: string | object,
  rootName: string = 'ApiResponse'
): string {
  let data: unknown;

  if (typeof jsonInput === 'string') {
    try {
      data = JSON.parse(jsonInput);
    } catch (err) {
      return `// Failed to parse JSON:\n// ${err instanceof Error ? err.message : String(err)}`;
    }
  } else {
    data = jsonInput;
  }

  const rootTypeName = sanitizeRootTypeName(rootName);

  if (data === null || data === undefined) {
    return `export type ${rootTypeName} = null;`;
  }

  const rootNode = inferTypeNode(data);
  const usedTypeNames = new Set<string>();
  const interfaceBlocks = new Map<string, string>();

  function reserveUniqueTypeName(candidate: string): string {
    if (!usedTypeNames.has(candidate)) {
      usedTypeNames.add(candidate);
      return candidate;
    }
    let suffix = 2;
    while (usedTypeNames.has(`${candidate}${suffix}`)) {
      suffix += 1;
    }
    const unique = `${candidate}${suffix}`;
    usedTypeNames.add(unique);
    return unique;
  }

  function emitObjectInterface(
    objNode: Extract<TypeNode, { kind: 'object' }>,
    hintName: string
  ): string {
    const interfaceName = reserveUniqueTypeName(hintName);
    // Reserve key before recursing so parent interface appears before children
    interfaceBlocks.set(interfaceName, '');

    const lines: string[] = [`export interface ${interfaceName} {`];
    if (objNode.fields.size === 0) {
      lines.push('  [key: string]: any;');
    } else {
      for (const [key, field] of objNode.fields.entries()) {
        const propKey = sanitizePropKey(key);
        const childHint = `${interfaceName}_${sanitizeTypePart(key)}`;
        const propType = renderType(field.node, childHint);
        const optMarker = field.optional ? '?' : '';
        lines.push(`  ${propKey}${optMarker}: ${propType};`);
      }
    }
    lines.push('}');

    interfaceBlocks.set(interfaceName, lines.join('\n'));
    return interfaceName;
  }

  function renderType(node: TypeNode, typeHint: string): string {
    switch (node.kind) {
      case 'primitive':
        return node.type;
      case 'never':
        return 'any';
      case 'array': {
        if (node.element.kind === 'never') {
          return 'any[]';
        }
        const elemType = renderType(node.element, typeHint);
        return node.element.kind === 'union' ? `(${elemType})[]` : `${elemType}[]`;
      }
      case 'object':
        return emitObjectInterface(node, typeHint);
      case 'union':
        return node.members.map((member) => renderType(member, typeHint)).join(' | ');
    }
  }

  if (rootNode.kind === 'object') {
    emitObjectInterface(rootNode, rootTypeName);
    return Array.from(interfaceBlocks.values()).filter(Boolean).join('\n\n');
  }

  // Reserve root type alias name upfront so nested item interfaces cannot collide with it
  usedTypeNames.add(rootTypeName);
  const itemHint = rootNode.kind === 'array' ? `${rootTypeName}Item` : `${rootTypeName}Value`;
  const renderedRootType = renderType(rootNode, itemHint);
  const nestedInterfaces = Array.from(interfaceBlocks.values()).filter(Boolean).join('\n\n');
  const rootAlias = `export type ${rootTypeName} = ${renderedRootType};`;

  return nestedInterfaces ? `${nestedInterfaces}\n\n${rootAlias}` : rootAlias;
}
