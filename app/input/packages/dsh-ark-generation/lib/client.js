window.__ModuleLoader__.load({
  id: '@baishang-ai/dsh-ark-generation',
  factory: () => ({
    inject: ['commandUi','remote','remote.commands'],
    apply(ctx) {
      const execute=async(session,line)=>{
        const result=await ctx.remote.commands.execute(session.sessionId,line,[]);
        if(!result.ok)throw new Error(result.error.message);
        const output=result.value?.result;
        if(!output||output.kind!=='success')throw new Error(output?.text??'生成方案命令未完成');
        return output;
      };
      ctx.effect(()=>ctx.commandUi.decorate({
        name:'generate-current',available:()=>true,
        ui:{kind:'popupSelect',
          async options(session,signal){
            signal.throwIfAborted();
            const result=await execute(session,'/generate-current list');
            signal.throwIfAborted();
            return JSON.parse(result.text);
          },
          async onSelect(option,session){await execute(session,`/generate-current start ${option.id}`);}
        }
      }),'ark-generation: current plan command');
    }
  })
});
