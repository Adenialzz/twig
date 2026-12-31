// 作为 DSH 的临时插件运行，只读取原生目录，不启动对话。
export const name = 'wiki-models';
export const inject = ['llm', 'agentDefaultModel'];

async function catalog(ctx, config) {
  await ctx.get('loader').await();
  if (config.skills) {
    const {skills, complete} = await ctx.get('skills').snapshot({cwd: process.cwd()});
    return {
      skills: skills.filter(skill => skill.invocation.userInvocable)
        .map(({name, description, path}) => ({name, description, path: path ?? ''})),
      errors: complete ? [] : ['DSH 技能发现不完整'],
    };
  }
  const llm = ctx.get('llm');
  const current = ctx.get('agentDefaultModel').currentSelection();
  const providers = llm.listProviders();
  const models = [];
  for (const {id: provider} of providers) {
    for (const {id, name} of await llm.listModels(provider)) {
      const {reasoning} = await llm.resolveModelInfo(provider, id);
      const selected = provider === current.provider && id === current.model;
      models.push({
        model: JSON.stringify([provider, id]),
        name: providers.length > 1 ? name + ' · ' + provider : name,
        selected,
        efforts: reasoning?.efforts.map(option => option.id) ?? [],
        default_effort: (selected && current.reasoningEffort) || reasoning?.defaultEffort,
      });
    }
  }
  return models;
}

export function apply(ctx, config) {
  const exit = ctx.get('appExit');
  catalog(ctx, config).then(result => {
    console.log(JSON.stringify(result));
    exit(0);
  }).catch(error => {
    console.error(error.message);
    exit(1);
  });
}
