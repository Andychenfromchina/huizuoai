window.__ModuleLoader__.load({
  id: "@baishang-ai/dsh-brand",
  factory: (require) => {
    const { jsx } = require("react/jsx-runtime");
    const { HuizuoLogo } = require("@deepseek-ai/dsh-client-ui-sidebar");
    const BRAND = Object.freeze({ name: "汇作AI" });

    // The declaring sidebar owns font size, spacing and the expanded/collapsed sizes.
    function HuizuoName() {
      return jsx("span", { children: BRAND.name });
    }

    function HuizuoHeroMark({ size, className }) {
      return jsx("span", { className, children: jsx(HuizuoLogo, { size }) });
    }

    function registerBrandSlots(slots) {
      return slots.inject("sidebar.brand.mark", () =>
        slots.inject("sidebar.brand.name", () =>
          slots.inject("conversation.hero.brand.mark", function* () {
            yield slots.register({ name: "sidebar.brand.mark", priority: -100 }, HuizuoLogo);
            yield slots.register({ name: "sidebar.brand.name", priority: -100 }, HuizuoName);
            yield slots.register({ name: "conversation.hero.brand.mark", priority: -100 }, HuizuoHeroMark);
          })));
    }

    const inject = ["slots"];
    function apply(ctx) {
      ctx.effect(() => registerBrandSlots(ctx.slots), "huizuo-brand: three visual slots");
    }
    return { BRAND, HuizuoLogo, HuizuoName, registerBrandSlots, apply, inject };
  }
});
