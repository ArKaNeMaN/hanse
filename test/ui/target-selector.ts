import { flushPromises, type VueWrapper } from "@vue/test-utils";

type ElementWrapper = ReturnType<VueWrapper["get"]>;

/** Open a shared `TargetSelector` trigger and return its dialog wrapper. */
export async function openTargetSelector(
  wrapper: VueWrapper,
  triggerSelector: string,
): Promise<ElementWrapper> {
  const trigger = wrapper.get(triggerSelector);
  await trigger.trigger("click");
  await flushPromises();
  const dialogId = trigger.attributes("aria-controls");
  if (dialogId === undefined) {
    throw new Error(`Missing aria-controls on ${triggerSelector}`);
  }
  return wrapper.get(`#${dialogId}`);
}

export function targetOption(dialog: ElementWrapper, label: string): ElementWrapper {
  const option = dialog
    .findAll('[role="option"]')
    .find((candidate) => candidate.find(".target-option__label").text() === label);
  if (option === undefined) {
    throw new Error(`Missing option: ${label}`);
  }
  return option;
}

/** Open the trigger at `triggerSelector` and click the option with the exact label. */
export async function chooseTargetOption(
  wrapper: VueWrapper,
  triggerSelector: string,
  label: string,
): Promise<void> {
  const dialog = await openTargetSelector(wrapper, triggerSelector);
  await targetOption(dialog, label).trigger("click");
  await flushPromises();
}

export function targetOptionLabels(dialog: ElementWrapper): string[] {
  return dialog
    .findAll('[role="option"]')
    .map((option) => option.find(".target-option__label").text());
}
