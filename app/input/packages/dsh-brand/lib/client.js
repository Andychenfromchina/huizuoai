window.__ModuleLoader__.load({
  id: "@baishang-ai/dsh-brand",
  factory: (require) => {
    const { jsx, Fragment } = require("react/jsx-runtime");
    const { HuizuoLogo } = require("@deepseek-ai/dsh-client-ui-sidebar");
    const BRAND = Object.freeze({ name: "汇作AI" });

    // The declaring sidebar owns font size, spacing and the expanded/collapsed sizes.
    function HuizuoName() {
      return jsx("span", { children: BRAND.name });
    }

    function HuizuoHeroMark({ size, className }) {
      return jsx("span", { className, children: jsx(HuizuoLogo, { size }) });
    }

    function HuizuoHeroCopy({ previewClassName, t }) {
      return jsx(Fragment, { children: [
        jsx("span", { children: t("member.hero.headline") }),
        jsx("span", { className: previewClassName, children: t("member.hero.preview") }),
      ] });
    }

    function registerBrandSlots(slots) {
      return slots.inject("sidebar.brand.mark", () =>
        slots.inject("sidebar.brand.name", () =>
          slots.inject("conversation.hero.brand.mark", () =>
            slots.inject("conversation.hero.copy", function* () {
              yield slots.register({ name: "sidebar.brand.mark", priority: -100 }, HuizuoLogo);
              yield slots.register({ name: "sidebar.brand.name", priority: -100 }, HuizuoName);
              yield slots.register({ name: "conversation.hero.brand.mark", priority: -100 }, HuizuoHeroMark);
              yield slots.register({ name: "conversation.hero.copy", priority: -100, locale: "membership" }, HuizuoHeroCopy);
            }))));
    }

    const inject = ["slots"];
    function apply(ctx) {
      ctx.effect(() => registerBrandSlots(ctx.slots), "huizuo-brand: four visual slots");
    }
    return { BRAND, HuizuoLogo, HuizuoName, registerBrandSlots, apply, inject };
  }
});
