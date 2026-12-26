/**
 * The ranking over catalogs of several servers. The tool names are publicly documented ones, the
 * descriptions are invented and name the same things as often as real ones do.
 */
import { expect, test } from 'bun:test';
import { rankTools } from '../../packages/tools/src/mcp-ranking';

const catalog = (server: string, entries: Record<string, string>) =>
  Object.entries(entries).map(([tool, text]) => ({
    name: `${server}__${tool}`,
    server,
    tool,
    fields: [],
    text,
  }));

const linear = catalog('linear', {
  CreateIssue: 'Create a single issue or sub-issue for a team.',
  CreateIssueLabel: 'Create a new issue label.',
  CreateIssueView: 'Create a saved issue view.',
  DeleteIssue: 'Delete an issue.',
  GetCurrentUser: 'Get the signed in user with their teams and assigned issues.',
  GetProjectUpdateDraft: 'Get the draft of a project update, with the issues that it names.',
  GetRiskAssessment: 'Get the risk assessment of the pull request of an issue.',
  ListIssueLabels: 'List the labels that issues can get.',
  ListIssues: 'List issues with optional filtering by team, state or assignee.',
  ListProjects: 'List projects.',
  ListTeams: 'List the teams the current user can access, with optional filtering.',
  ListUsers: 'List users.',
  RetrieveEntities: 'Retrieve issues, projects and documents by their identifier.',
  SearchDocumentation: 'Search the Linear documentation, for example how to file issues.',
  SearchEntities: 'Search issues, projects, initiatives and documents by text.',
  SuggestIssueProperties: 'Get suggestions for the properties of an issue.',
  UpdateIssue: 'Update an issue.',
  UpdateIssueLabel: 'Update an issue label.',
});

const github = catalog('github', {
  add_issue_comment: 'Add a comment to an issue of a repository.',
  create_branch: 'Create a branch in a repository.',
  create_issue: 'Create an issue in a repository.',
  create_pull_request: 'Open a pull request in a repository.',
  get_file_contents: 'Get the contents of a file or folder of a repository.',
  get_me: 'Get the signed in user, for requests about their own issues and pull requests.',
  list_branches: 'List the branches of a repository.',
  list_commits: 'List the commits of a branch.',
  list_issues: 'List the issues of a repository.',
  list_pull_requests: 'List the pull requests of a repository.',
  merge_pull_request: 'Merge a pull request.',
  search_code: 'Search code in all repositories.',
  search_repositories: 'Search for repositories.',
});

const slack = catalog('slack', {
  slack_add_reaction: 'Add a reaction emoji to a message.',
  slack_get_channel_history: 'Get recent messages from a channel.',
  slack_get_thread_replies: 'Get all replies of a message thread.',
  slack_get_user_profile: 'Get the profile of a user.',
  slack_get_users: 'Get the users of the workspace.',
  slack_list_channels: 'List the channels of the workspace.',
  slack_post_message: 'Post a new message to a channel.',
  slack_reply_to_thread: 'Reply to a message thread in a channel.',
});

const notion = catalog('notion', {
  'notion-create-comment': 'Add a comment to a page.',
  'notion-create-database': 'Create a database under a page.',
  'notion-create-pages': 'Create one or more pages.',
  'notion-fetch': 'Get a page or database by its URL.',
  'notion-get-comments': 'Get the comments of a page.',
  'notion-get-users': 'List the users of the workspace.',
  'notion-move-pages': 'Move pages or databases to a new parent page.',
  'notion-search': 'Search pages and databases of the workspace.',
  'notion-update-page': 'Change the properties or content of a page.',
});

const drive = catalog('google-drive', {
  copy_file: 'Copy a file.',
  create_file: 'Create or upload a file.',
  download_file_content: 'Download the content of a file.',
  get_file_metadata: 'Get the metadata of a file.',
  get_file_permissions: 'List who can access a file.',
  list_recent_files: 'List the files that were used last.',
  list_drives: 'List the shared drives.',
  read_file_content: 'Read a file as text.',
  search_files: 'Search files by name or text.',
});

const servers = { linear, github, slack, notion, 'google-drive': drive };
const all = Object.values(servers).flat();

/** Each server, the words of a model and the tool that has to be among the first three. */
const asked: [keyof typeof servers, string, string][] = [
  ['linear', 'get issues', 'ListIssues'],
  ['linear', 'search issues', 'ListIssues'],
  ['linear', 'filters teams issues', 'ListIssues'],
  ['github', 'get issues', 'list_issues'],
  ['github', 'show open pull requests', 'list_pull_requests'],
  ['github', 'new issue create', 'create_issue'],
  ['github', 'read file', 'get_file_contents'],
  ['github', 'find repository', 'search_repositories'],
  ['slack', 'get channels', 'slack_list_channels'],
  ['slack', 'read channel messages', 'slack_get_channel_history'],
  ['slack', 'send message', 'slack_post_message'],
  ['slack', 'find users', 'slack_get_users'],
  ['slack', 'add reaction', 'slack_add_reaction'],
  ['notion', 'find pages', 'notion-search'],
  ['notion', 'edit page', 'notion-update-page'],
  ['notion', 'new page create', 'notion-create-pages'],
  ['notion', 'list comments', 'notion-get-comments'],
  ['notion', 'add comment', 'notion-create-comment'],
  ['google-drive', 'find files', 'search_files'],
  ['google-drive', 'show recent files', 'list_recent_files'],
  ['google-drive', 'open file content', 'read_file_content'],
  ['google-drive', 'add file', 'create_file'],
  ['google-drive', 'file permissions', 'get_file_permissions'],
];

test.each(asked)('%s: "%s" finds %s', (server, query, tool) => {
  const first = (tools: typeof all, words: string) =>
    rankTools(tools, words)
      .slice(0, 3)
      .map(({ name }) => name);
  const wanted = `${server}__${tool}`;
  // With the server chosen, its name changes nothing.
  expect(first(servers[server], query)).toContain(wanted);
  expect(rankTools(servers[server], `${server} ${query}`)).toEqual(
    rankTools(servers[server], query),
  );
  // Without a choice, its name leads there.
  expect(first(all, `${server} ${query}`)).toContain(wanted);
});

const names = (tools: typeof all, query: string) => rankTools(tools, query).map(({ tool }) => tool);

test('verbs of one group count the same, and a singular word finds what a plural does', () => {
  expect(names(linear, 'get issues')).toEqual(names(linear, 'list issues'));
  expect(names(linear, 'get issue')).toEqual(names(linear, 'get issues'));
  expect(names(linear, 'remove issues')[0]).toBe('DeleteIssue');
});

test('for the requests of the call ListIssues is first, with and without a chosen server', () => {
  for (const query of ['get issues', 'search issues']) {
    expect(names(linear, `linear ${query}`)[0]).toBe('ListIssues');
    expect(names(all, `linear ${query}`)[0]).toBe('ListIssues');
  }
});

test('a general verb after the first one is a thing', () => {
  const projects = catalog('tracker', {
    ListProjects: 'List projects.',
    ListProjectUpdates: 'List what was written about projects.',
  });
  for (const query of ['get project update', 'get project updates'])
    expect(names(projects, query)[0]).toBe('ListProjectUpdates');
});

test('a later verb of the same group is a thing too', () => {
  const contacts = catalog('crm', {
    GetContacts: 'Get contacts.',
    ListContacts: 'List all contacts.',
    GetContactLists: 'Get the groups that contacts are sorted into.',
  });
  for (const query of ['get contact list', 'get contact lists'])
    expect(names(contacts, query)[0]).toBe('GetContactLists');
});

test('a server name in another form asks for that thing', () => {
  expect(names(drive, 'list drives')[0]).toBe('list_drives');
  expect(names(drive, 'list shared drives')[0]).toBe('list_drives');
});

test('a name without a verb is told apart by the verb of its description', () => {
  const skills = catalog('', {
    'release-notes': 'Read the notes of a release.',
    'release-publishing': 'Creates a release.',
  });
  expect(names(skills, 'create release')[0]).toBe('release-publishing');
  expect(names(skills, 'create')).toEqual(['release-publishing']);
});

test('the name of the only server still counts where a tool name holds it', () => {
  const calendar = catalog('calendar', {
    list_events: 'List the entries of one day.',
    list_calendars: 'List what the user can see.',
  });
  expect(names(calendar, 'list calendars')[0]).toBe('list_calendars');
  expect(names(calendar, 'calendar')).toEqual(['list_calendars', 'list_events']);
});
