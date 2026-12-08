/** Loop-row conditional deferral for the generated client runtime. */
export function signalsLoopConditionalRuntime(native = true): string {
  return `  // A :for row is a clone of its template, so a conditional element in the row
  // is built for every row whether or not its condition ever holds; :if then
  // parks the false ones. In WebKit a <video> or <audio> sets up a media player
  // as it is created: a message list with one media slot per attachment took
  // 1.8s to render instead of 18ms, and every row paid for elements it never
  // showed. Before any row is cloned, each eligible conditional element in the
  // row template is moved into a <template> carrying its condition. Template
  // content is inert, so a cloned row builds the element only when the
  // condition holds (bindIf clones template content on the first true).
  //
  // Left alone: an if/else chain (its branches must stay siblings), an element
  // that is also a loop, a component (its setup script is a sibling), and
  // anything holding a script.
  var IF_ATTRS = [':if', 'x-if', '@if'];
  var FOR_ATTRS = [':for', 'x-for', '@for'];
  function _firstAttr(el, attrs) {
    for (var i = 0; i < attrs.length; i++) if (el.hasAttribute(attrs[i])) return attrs[i];
    return null;
  }
  function eligibleBranchBase(el) {
    if (_firstAttr(el, FOR_ATTRS) || getElseAttrInfo(el)) return false;
    var next = el.nextElementSibling;
    if (next && (getElseAttrInfo(next) || next.tagName === 'SCRIPT')) return false;
    return !el.hasAttribute('data-stx-scope') && !el.hasAttribute('x-data');
  }
  function deferRowConditionals(root) {
    if (${native ? 'stxHost.isNative || ' : ''}!root || !root.querySelectorAll || typeof document === 'undefined' || !document.createElement) return;
    if (!document.createElement('template').content) return;
    var candidates = Array.prototype.slice.call(root.querySelectorAll('*'));
    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i];
      if (el.tagName === 'TEMPLATE' || !el.parentNode) continue;
      var attr = _firstAttr(el, IF_ATTRS);
      if (!attr || !eligibleBranchBase(el) || el.querySelector('script') || el.hasAttribute('data-stx-lazy')) continue;
      var holder = document.createElement('template');
      holder.setAttribute(attr, el.getAttribute(attr));
      el.removeAttribute(attr);
      el.parentNode.insertBefore(holder, el);
      holder.content.appendChild(el);
    }
  }

  // A conditional branch that holds a COMPONENT is the heaviest thing a row can
  // carry and the one a row almost never shows: an inline editor for the one
  // row that is open. Cloned into every row only to be parked by :if, a 200-line
  // editor was a third of the time it took to draw a list, twice over (the
  // clone, then the walk that gives each cloned component its own scope id).
  // deferRowConditionals cannot take it (it holds a setup script, and a
  // <template> in a row is cloned with its content all the same), so the row
  // template keeps an EMPTY element with the same condition and the branch
  // lives once, here. bindIf fills the element from it the first time the
  // condition holds (materializeLazyBranch), as it would have been cloned.
  var __stxLazyBranches = new Map();
  var __stxLazyCounter = 0;
  function shareHeavyRowBranches(root) {
    if (${native ? 'stxHost.isNative || ' : ''}!root || !root.querySelectorAll || typeof document === 'undefined' || !document.createDocumentFragment) return;
    var candidates = Array.prototype.slice.call(root.querySelectorAll('[data-stx-scope]'));
    if (!candidates.length) return;
    var branches = [];
    candidates.forEach(function(component) {
      for (var el = component.parentElement; el; el = el.parentElement) {
        if (el.tagName === 'TEMPLATE') return;
        if (_firstAttr(el, IF_ATTRS)) {
          if (branches.indexOf(el) === -1 && eligibleBranchBase(el)) branches.push(el);
          return;
        }
        if (!root.contains(el)) return;
      }
    });
    branches.forEach(function(el) {
      // An outer candidate already took this one's children with it.
      if (!root.contains(el)) return;
      var holder = document.createDocumentFragment();
      while (el.firstChild) holder.appendChild(el.firstChild);
      var id = 'lz' + (++__stxLazyCounter);
      __stxLazyBranches.set(id, Array.prototype.slice.call(holder.childNodes));
      el.__stx_lazy_holder = holder;
      el.setAttribute('data-stx-lazy', id);
    });
  }
  // Fill a row's empty conditional element with a copy of its branch, with the
  // component ids of THIS copy, before the branch is hydrated and bound.
  function materializeLazyBranch(el) {
    var id = el.getAttribute && el.getAttribute('data-stx-lazy');
    if (!id) return;
    el.removeAttribute('data-stx-lazy');
    var source = __stxLazyBranches.get(id);
    if (!source) return;
    var fragment = document.createDocumentFragment();
    source.forEach(function(node) { fragment.appendChild(${native ? 'stxHost.clone(node)' : 'node.cloneNode(true)'}); });
    el.appendChild(fragment);
    remapForComponentScopes([el]);
  }
`;
}

export const SIGNALS_LOOP_CONDITIONAL_RUNTIME = signalsLoopConditionalRuntime()
