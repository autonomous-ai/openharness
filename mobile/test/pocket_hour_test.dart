import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/p2p/terminal_p2p_link.dart';
import 'package:harness_mobile/p2p/terminal_p2p_plugin.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import 'p2p/fakes.dart';

/// What an hour in a pocket costs a phone with one terminal open on a TURN link (#5314): the
/// `terminal_alive` frames it sends and the TURN→direct trials it negotiates, each a full round of
/// ICE and signalling. Android keeps the app running there, so whatever is on a timer goes on.
void main() {
  test('an hour in a pocket sends nothing', () {
    fakeAsync((async) {
      final epoch = DateTime(2026, 12, 14);
      final sent = <String>[];
      Object? openRequestId;
      final session = TerminalSession(
        machineId: 'm',
        agentId: 'a',
        agentName: 'a',
        engineId: 'claude',
        send: (type, payload) async {
          sent.add(type);
          if (type == 'terminal_open') openRequestId = payload['requestId'];
          return true;
        },
        sendBinary: (_) async => true,
        client: const TerminalClientDescriptor(kind: 'phone', name: 'Pat'),
      );
      session.open();
      async.flushMicrotasks();
      const streamId = '00000000-0000-4000-8000-000000000001';
      session.handleFrame('terminal_ready', {
        'requestId': openRequestId,
        'agentId': 'a',
        'protocolVersion': TerminalSession.protocolVersion,
        'streamId': streamId,
      });
      session.handleBinary(_frame(TerminalBinaryKind.keyframe, streamId, 0));
      async.flushMicrotasks();
      expect(session.acceptsInput, isTrue);

      // The machine's p2p side: one link, up on TURN.
      final links = FakeLinkFactory();
      final plugins = TerminalP2pPlugins(
        links: links,
        now: () => async.getClock(epoch).now(),
      );
      final host = FakeHost();
      final plugin = plugins.create(host, 'machine-1') as TerminalP2pPlugin;
      host.plugin = plugin;
      plugin.onConnectedAck({'machineId': 'machine-1', 'p2p': enabledPolicy});
      plugin.onSessionReady();
      unawaited(plugin.prepareOpen('r0'));
      links.last.open(transport: TerminalP2pTransport.relay);
      async.flushMicrotasks();

      // Into the pocket, as the shell and the app take it there.
      session.pocket();
      plugins.pause();
      sent.clear();

      // The daemon: a sync frame every five seconds while the lease holds, and the stream closed
      // once 30 s pass with no heartbeat. Every trial lands on TURN again: no gain.
      var lastAlive = async.elapsed;
      var seq = 0;
      var closed = false;
      var aliveSeen = 0;
      for (var at = 0; at < 3600; at += 5) {
        async.elapse(const Duration(seconds: 5));
        final alive = sent.where((type) => type == 'terminal_alive').length;
        if (alive > aliveSeen) {
          aliveSeen = alive;
          lastAlive = async.elapsed;
        }
        if (!closed) {
          if (async.elapsed - lastAlive > const Duration(seconds: 30)) {
            closed = true;
            session.handleFrame('terminal_closed', {
              'streamId': streamId,
              'reason': 'heartbeat timeout',
            });
          } else {
            session.handleBinary(
              _frame(TerminalBinaryKind.sync, streamId, ++seq),
            );
          }
        }
        for (final trial in links.created.skip(1)) {
          if (!trial.started || trial.ready || trial.stopped) continue;
          trial.open(transport: TerminalP2pTransport.relay);
        }
        async.flushMicrotasks();
      }

      final alive = sent.where((type) => type == 'terminal_alive').length;
      final trials = links.created.where((link) => link.upgrade).length;
      // ignore: avoid_print
      print(
        'pocket hour (1 terminal, TURN): terminal_alive=$alive, '
        'p2p trials=$trials',
      );
      expect(alive, 0);
      expect(trials, 0);
      plugin.dispose();
      session.dispose();
    });
  });
}

TerminalBinaryFrame _frame(TerminalBinaryKind kind, String streamId, int seq) =>
    TerminalBinaryFrame(
      kind: kind,
      streamId: streamId,
      seq: seq,
      bytes: kind == TerminalBinaryKind.keyframe
          ? Uint8List.fromList(utf8.encode('prompt> '))
          : Uint8List(0),
      compressed: false,
      cols: kind == TerminalBinaryKind.keyframe ? 80 : null,
      rows: kind == TerminalBinaryKind.keyframe ? 24 : null,
    );
