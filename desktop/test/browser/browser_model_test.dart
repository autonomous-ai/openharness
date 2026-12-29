import 'package:flutter_test/flutter_test.dart';
import 'package:harness/browser/browser_settings.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';

void main() {
  Agent agent([Object? browser]) =>
      Agent.fromJson({'id': 'a1', 'name': 'Faye', 'browser': ?browser});

  test('Agent.fromJson keeps known browser values and drops unknown ones', () {
    expect(agent().browser, isNull);
    expect(
      agent({'state': 'setup', 'step': 'starting_podman'}).browser,
      const AgentBrowser(state: 'setup', step: 'starting_podman'),
    );
    expect(
      agent({'state': 'failed', 'error': 'podman_down'}).browser,
      const AgentBrowser(state: 'failed', error: 'podman_down'),
    );
    expect(
      agent({'state': 'ready'}).browser,
      const AgentBrowser(state: 'ready'),
    );
    // A step only in setup, an error only in failed, and only known ones.
    expect(
      agent({'state': 'ready', 'step': 'building', 'error': 'podman_down'})
          .browser,
      const AgentBrowser(state: 'ready'),
    );
    expect(
      agent({'state': 'setup', 'step': 'unknown_step'}).browser,
      const AgentBrowser(state: 'setup'),
    );
    expect(
      agent({'state': 'failed', 'error': 'Podman exploded'}).browser,
      const AgentBrowser(state: 'failed'),
    );
    expect(agent({'state': 'flying'}).browser, isNull);
    expect(agent('ready').browser, isNull);
    // A rename keeps it.
    expect(
      agent({'state': 'ready'}).copyWith(name: 'Juno').browser,
      const AgentBrowser(state: 'ready'),
    );
  });

  test('keeps cause, machine and platform on a failed browser', () {
    expect(
      agent({
        'state': 'failed',
        'error': 'needs_setup',
        'cause': 'no_machine',
        'machine': 'podman-machine-default',
        'platform': 'darwin',
      }).browser,
      const AgentBrowser(
        state: 'failed',
        error: 'needs_setup',
        cause: 'no_machine',
        machine: 'podman-machine-default',
        platform: 'darwin',
      ),
    );
    expect(
      agent({
        'state': 'failed',
        'error': 'podman_down',
        'machine': 'harness',
        'platform': 'linux',
      }).browser,
      const AgentBrowser(
        state: 'failed',
        error: 'podman_down',
        machine: 'harness',
        platform: 'linux',
      ),
    );
  });

  test('drops a cause or platform it does not know, and a cause, machine or '
      'platform on a browser that is not failed', () {
    expect(
      agent({
        'state': 'failed',
        'error': 'needs_setup',
        'cause': 'no_luck',
        'platform': 'win32',
      }).browser,
      const AgentBrowser(state: 'failed', error: 'needs_setup'),
    );
    // A cause belongs to needs_setup only.
    expect(
      agent({'state': 'failed', 'error': 'podman_down', 'cause': 'wont_start'})
          .browser,
      const AgentBrowser(state: 'failed', error: 'podman_down'),
    );
    for (final state in ['setup', 'starting', 'ready']) {
      expect(
        agent({
          'state': state,
          'cause': 'no_podman',
          'machine': 'harness',
          'platform': 'darwin',
        }).browser,
        AgentBrowser(state: state),
      );
    }
  });

  test('a machine that is not a plain name is dropped', () {
    for (final machine in ['a;b', '-x', 'a' * 65, '', 'a b', 7]) {
      expect(
        agent({
          'state': 'failed',
          'error': 'podman_memory',
          'machine': machine,
          'platform': 'darwin',
        }).browser,
        const AgentBrowser(
          state: 'failed',
          error: 'podman_memory',
          platform: 'darwin',
        ),
        reason: '$machine',
      );
    }
    expect(
      agent({'state': 'failed', 'error': 'podman_memory', 'machine': 'a' * 64})
          .browser!
          .machine,
      'a' * 64,
    );
  });

  test('a cause, machine or platform change is a browser change', () {
    Agent failed(Map<String, Object> extra) =>
        agent({'state': 'failed', 'error': 'needs_setup', ...extra});
    final base = failed({
      'cause': 'no_machine',
      'machine': 'harness',
      'platform': 'darwin',
    });
    expect(
      AppNotifier.agentsEqual(
        [base],
        [
          failed({
            'cause': 'no_machine',
            'machine': 'harness',
            'platform': 'darwin',
          }),
        ],
      ),
      isTrue,
    );
    for (final changed in [
      {'cause': 'wont_start', 'machine': 'harness', 'platform': 'darwin'},
      {'cause': 'no_machine', 'machine': 'other', 'platform': 'darwin'},
      {'cause': 'no_machine', 'machine': 'harness', 'platform': 'linux'},
    ]) {
      expect(
        AppNotifier.agentsEqual([base], [failed(changed)]),
        isFalse,
        reason: '$changed',
      );
    }
  });

  test('reads the screen in every state', () {
    for (final state in ['setup', 'starting', 'ready', 'failed']) {
      expect(
        agent({
          'state': state,
          'screen': {'width': 1920, 'height': 1080},
        }).browser!.screen,
        (width: 1920, height: 1080),
        reason: state,
      );
      expect(agent({'state': state}).browser!.screen, isNull, reason: state);
    }
  });

  test('drops a screen it cannot use', () {
    for (final screen in <Object>[
      {'width': 0, 'height': 1080},
      {'width': -1, 'height': 1080},
      {'width': '1920', 'height': 1080},
      {'width': 1920.5, 'height': 1080},
      {'width': 20000, 'height': 1080},
      {'width': 1920},
      'x',
    ]) {
      expect(
        agent({'state': 'ready', 'screen': screen}).browser,
        const AgentBrowser(state: 'ready'),
        reason: '$screen',
      );
    }
    expect(AgentBrowser.defaultScreen, (width: 1080, height: 1920));
  });

  test('a screen change is a browser change', () {
    Agent ready(int width) => agent({
      'state': 'ready',
      'screen': {'width': width, 'height': 1080},
    });
    expect(AppNotifier.agentsEqual([ready(1920)], [ready(1920)]), isTrue);
    expect(AppNotifier.agentsEqual([ready(1920)], [ready(1366)]), isFalse);
    expect(ready(1920).browser == ready(1366).browser, isFalse);
    expect(agent({'state': 'ready'}).browser == ready(1920).browser, isFalse);
  });

  test('agentsEqual sees a browser state change', () {
    final starting = agent({'state': 'starting'});
    expect(
      AppNotifier.agentsEqual(
        [starting],
        [
          agent({'state': 'starting'}),
        ],
      ),
      isTrue,
    );
    expect(
      AppNotifier.agentsEqual(
        [starting],
        [
          agent({'state': 'ready'}),
        ],
      ),
      isFalse,
    );
    expect(
      AppNotifier.agentsEqual(
        [
          agent({'state': 'setup', 'step': 'installing'}),
        ],
        [
          agent({'state': 'setup', 'step': 'building'}),
        ],
      ),
      isFalse,
    );
    expect(AppNotifier.agentsEqual([agent()], [starting]), isFalse);
  });

  test('settings read what the machine sends and save with a password only '
      'when one is given', () {
    final settings = BrowserSettings.fromJson({
      'proxy': {
        'scheme': 'https',
        'host': 'proxy.example',
        'port': 443,
        'username': 'ken',
        'passwordSet': true,
      },
      'timeZone': 'Asia/Ho_Chi_Minh',
      'languages': 'vi-VN, en-US',
      'screen': '1366x768',
      'humanInput': false,
      'humanSpeed': 'fast',
      'device': {
        'gpuVendor': 'Apple',
        'gpuRenderer': 'Apple M3',
        'cpuCores': 8,
        'memoryGb': 16,
      },
    });
    final saved = settings.toSave();
    expect(saved, {
      'proxy': {
        'scheme': 'https',
        'host': 'proxy.example',
        'port': 443,
        'username': 'ken',
      },
      'timeZone': 'Asia/Ho_Chi_Minh',
      'languages': 'vi-VN, en-US',
      'screen': '1366x768',
      'humanInput': false,
      'humanSpeed': 'fast',
      'device': {
        'gpuVendor': 'Apple',
        'gpuRenderer': 'Apple M3',
        'cpuCores': 8,
        'memoryGb': 16,
      },
    });
    expect(
      (settings.toSave(password: 'secret')['proxy'] as Map)['password'],
      'secret',
    );
    // What the machine sends that this build does not know falls back to the defaults.
    final odd = BrowserSettings.fromJson({
      'proxy': {'scheme': 'ftp', 'host': 'x', 'port': 1},
      'screen': 'huge',
      'humanSpeed': 'warp',
    });
    expect(odd.proxy, isNull);
    expect(odd.screen, '1080x1920');
    // A size a newer machine offers stays as it is, so saving another setting never changes the screen.
    expect(
      BrowserSettings.fromJson({'screen': '2560x1440'}).screen,
      '2560x1440',
    );
    expect(BrowserSettings.screens.first, '1080x1920');
    expect(const BrowserSettings(languages: 'en-US').screen, '1080x1920');
    expect(odd.humanInput, isTrue);
    expect(odd.humanSpeed, 'normal');
    expect(odd.device, isNull);
  });
}
