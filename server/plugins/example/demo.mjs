// Demo mode (app/src/lib/demo-plugins.ts): the app runs this plugin in-process with the same core as the
// backend, against memory instead of files. Fictional data only.
export default {
  // Off in the demo (Mails is the plugin to show); Settings → Plugins switches it on.
  enabled: false,
  settings: { greeting: 'Demo', tags: ['demo'] },
  // No companion in Hermes: this plugin never calls ctx.hermes.rpc.
  rpc: null,
};
