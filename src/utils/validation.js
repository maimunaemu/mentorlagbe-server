export function isPlausiblePhone(value) {
  if (
    typeof value !== "string" ||
    value.length < 7 ||
    value.length > 20 ||
    !/^\+?[0-9][0-9 -]*$/.test(value)
  ) {
    return false;
  }

  return (value.match(/\d/g) ?? []).length >= 7;
}
