// A success message that existed before a click is not fresh confirmation.
// Compare only the chosen target, rather than unrelated page animations.
function freshCondition(before, after) {
  if (!after.matched) return false;
  if (!before || !before.matched) return true;
  return (
    before.documentId !== after.documentId ||
    before.targetToken !== after.targetToken ||
    after.targetMutation > before.targetMutation ||
    before.url !== after.url
  );
}
module.exports = { freshCondition };
