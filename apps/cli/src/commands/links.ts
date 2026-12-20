import type { Command } from 'commander';
import { addLink, linkedKnowledge, listLinks, removeLink, type LinkView } from '@projectbrain/core';
import { emit } from '../common.js';
import { tx } from '../i18n.js';
import type { Io } from '../io.js';
import { withCommon, withProject, type CommonOptions } from './shared-options.js';

const formatLinks = (links: LinkView[]) =>
  links.length === 0
    ? `${tx('No linked projects. "projectbrain links add <project>" shares another project\'s decisions and rules with agents here.')}\n`
    : `${links.map((l) => `${l.name.padEnd(20)} ${l.uid.slice(0, 8)}  ${l.root ?? `(${tx('not in the registry any more')})`}`).join('\n')}\n`;

export function registerLinkCommands(program: Command, io: Io): void {
  const links = program
    .command('links')
    .description('related projects whose active decisions and rules agents here may read (read-only; there is no MCP tool for links)');

  withCommon(links.command('list', { isDefault: true }).description('list linked projects'), { actor: false }).action((opts: { json?: boolean }) =>
    withProject(io, (ctx) => emit(io, opts.json, listLinks(ctx), formatLinks)),
  );

  withCommon(
    links
      .command('add')
      .description('link a registered project: its active decisions and rules appear in this project\'s agent context')
      .argument('<project>', 'name, uid or path of a registered project'),
  ).action((ref: string, opts: CommonOptions) =>
    withProject(io, (ctx) => {
      const link = addLink(ctx, ref, io.cwd, opts.as);
      const [k] = linkedKnowledge(ctx).filter((x) => x.uid === link.uid);
      emit(io, opts.json, link, (l) =>
          `${tx('Linked "{name}". Agents in {project} now see its {decisions} active decision(s) and {rules} active rule(s), read-only.', { name: l.name, project: ctx.projectName, decisions: k?.decisions.length ?? 0, rules: k?.rules.length ?? 0 })}\n`);
    }),
  );

  withCommon(links.command('remove').description('unlink a project').argument('<project>', 'name, uid or path')).action((ref: string, opts: CommonOptions) =>
    withProject(io, (ctx) => emit(io, opts.json, removeLink(ctx, ref, io.cwd, opts.as), (l) => `${tx('Unlinked "{name}".', { name: l.name })}\n`)),
  );
}
