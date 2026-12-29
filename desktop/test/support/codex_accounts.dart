/// What a computer answers `accounts_list`, for the start and the list alike, when each of its Codex [folders]
/// (`codex_profiles_list` rows) is an added account by the row's id, named as the row is. New agents of either engine
/// start on System default.
Map<String, dynamic> codexAccounts(List<Map<String, dynamic>> folders) => {
  'engines': [
    {
      'engine': 'codex',
      'accounts': [
        {'id': 'codex-default', 'state': 'in', 'inUse': true},
        for (final row in folders)
          {'id': row['id'], 'name': row['label'], 'state': 'in'},
      ],
      'newAgents': 'codex-default',
      'newAgentsHome': null,
    },
    {
      'engine': 'claude',
      'accounts': [
        {'id': 'claude-default', 'state': 'in', 'inUse': true},
      ],
      'newAgents': 'claude-default',
      'newAgentsHome': null,
    },
  ],
};
