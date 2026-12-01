import time

import pytest

from core.block import Block
from core.blockchain import Blockchain
from sync.consensus import Proposal
from sync.sync_manager import MAX_FAIL_COUNT


URL = "http://localhost:8001"


def test_pull_adds_missing_blocks(make_manager, add_peer, network, build_chain, codes):
    m = make_manager()
    remote = build_chain("remote", 3)
    network.set_peer(URL, remote)

    res = m.sm.sync_from_peer(add_peer(m))

    assert res["status"] == "success" and res["blocks_added"] == 3
    assert [b.hash for b in m.bc.chain] == [b.hash for b in remote.chain]
    assert m.bc.is_valid().is_valid
    assert len(Blockchain(storage_path=m.bc.storage.file_path).chain) == 4
    assert {"SYNC_STARTED", "SYNC_COMPLETED"} <= set(codes(m.log))


def test_tampered_block_is_rejected_and_chain_untouched(make_manager, add_peer, network,
                                                        build_chain, codes):
    m = make_manager()
    network.set_peer(URL, build_chain("remote", 3))
    network.chains[URL][2]["transactions"][0]["land_id"] = "ПОДМЕНА"
    before = [b.hash for b in m.bc.chain]

    res = m.sm.sync_from_peer(add_peer(m))

    assert res["status"] == "error" and res["blocks_added"] == 0
    assert [b.hash for b in m.bc.chain] == before
    assert m.bc.is_valid().is_valid
    assert "SYNC_BATCH_REJECTED" in codes(m.log)


def test_foreign_fork_is_not_applied(make_manager, add_peer, network, build_chain, add_block):
    remote = build_chain("remote", 3)
    local = build_chain("local", 0)
    add_block(local)
    m = make_manager(bc=local)
    network.set_peer(URL, remote)
    before = [b.hash for b in local.chain]

    res = m.sm.sync_from_peer(add_peer(m))

    assert res["status"] == "error"
    assert [b.hash for b in m.bc.chain] == before


def test_network_error_during_pull_keeps_chain(make_manager, add_peer, network, build_chain):
    m = make_manager()
    network.set_peer(URL, build_chain("remote", 2))
    network.block_error = RuntimeError("обрыв соединения")

    res = m.sm.sync_from_peer(add_peer(m))

    assert res["status"] == "error" and len(m.bc.chain) == 1
    assert m.sm._syncing is False


def test_node_catches_up_after_disconnect(make_manager, add_peer, network, build_chain, codes):
    m = make_manager()
    add_peer(m, status="online")
    network.down.add(URL)
    for _ in range(MAX_FAIL_COUNT):
        m.sm._poll_peers_once()
    assert m.registry.get_all_peers()[0].status == "offline"
    assert "PEER_UNREACHABLE" in codes(m.log)

    network.down.clear()
    network.set_peer(URL, build_chain("remote", 4))
    m.sm._poll_peers_once()

    assert m.registry.get_all_peers()[0].status == "online"
    assert "PEER_RECOVERED" in codes(m.log)
    assert len(m.bc.chain) == 5 and m.sm.get_node_state() == "synced"


def test_peer_stays_online_until_max_fails(make_manager, add_peer, network):
    m = make_manager()
    add_peer(m, status="online")
    network.down.add(URL)
    for _ in range(MAX_FAIL_COUNT - 1):
        m.sm._poll_peers_once()
    assert m.registry.get_all_peers()[0].status == "online"


def test_trigger_sync_no_peers_and_already_synced(make_manager, add_peer, network, build_chain):
    m = make_manager()
    assert m.sm.trigger_sync()["result"] == "no_peers"
    network.set_peer(URL, build_chain("remote", 0))
    add_peer(m)
    assert m.sm.trigger_sync()["result"] == "already_synced"


def test_node_state_behind_and_corrupted(make_manager, add_peer):
    m = make_manager()
    assert m.sm.get_node_state() == "synced"
    add_peer(m, status="online", chain_length=5)
    assert m.sm.get_node_state() == "behind"
    m.bc.chain[0].transactions[0]["land_id"] = "ПОДМЕНА"
    assert m.sm.get_node_state() == "corrupted"


def _proposal(m, tx):
    block = Block(index=len(m.bc.chain), timestamp=1792009999, transactions=[tx],
                  previous_hash=m.bc.chain[-1].hash)
    return m.cm.create_proposal(block.to_dict(), "node_8000")


def test_block_is_added_only_after_quorum(make_manager, make_tx, codes):
    m = make_manager(with_consensus=True)
    p = _proposal(m, make_tx())

    m.sm.process_vote(p.proposal_id, "node_8000", "accept")
    assert len(m.bc.chain) == 1

    res = m.sm.process_vote(p.proposal_id, "node_8001", "accept")
    assert res["status"] == "success" and len(m.bc.chain) == 2
    assert m.bc.chain[-1].status == "confirmed"
    assert m.bc.is_valid().is_valid
    assert m.cm.get_pending_proposals() == []
    assert "QUORUM_REACHED" in codes(m.log)


def test_rejected_by_quorum_block_is_not_added(make_manager, make_tx):
    m = make_manager(with_consensus=True)
    p = _proposal(m, make_tx())
    m.sm.process_vote(p.proposal_id, "node_8001", "reject")
    m.sm.process_vote(p.proposal_id, "node_8002", "reject")
    assert len(m.bc.chain) == 1


def test_old_proposal_is_rejected_by_timeout(make_manager, codes):
    m = make_manager(with_consensus=True)
    p = m.cm.create_proposal({"index": 1}, "node_8000")
    p.created_at = int(time.time()) - 31
    m.sm.check_timeouts()
    assert p.status == "rejected"
    assert "CONSENSUS_TIMEOUT" in codes(m.log)


def test_syncing_flag_reset_after_rejected_sync(make_manager, add_peer, network, build_chain):
    m = make_manager()
    network.set_peer(URL, build_chain("remote", 2))
    network.chains[URL][1]["hash"] = "0" * 64
    add_peer(m, status="online")
    m.sm.trigger_sync()
    assert m.sm.get_node_state() != "syncing"


def test_two_blocks_on_same_position_cannot_both_be_confirmed(make_manager, make_tx):
    m = make_manager(with_consensus=True)
    p1 = _proposal(m, make_tx())
    block2 = Block(index=1, timestamp=1792009999, transactions=[make_tx()],
                   previous_hash=m.bc.chain[-1].hash)
    m.cm.proposals["p2"] = Proposal("p2", block2.to_dict(), "node_8000", int(time.time()))
    for pid in (p1.proposal_id, "p2"):
        m.sm.process_vote(pid, "node_8000", "accept")
        m.sm.process_vote(pid, "node_8001", "accept")
    assert len(m.bc.chain) == 2 and m.bc.is_valid().is_valid


def test_mempool_cleared_after_quorum(make_manager, make_tx_obj):
    m = make_manager(with_consensus=True)
    tx = make_tx_obj()
    m.bc.add_transaction(tx)
    p = _proposal(m, tx.to_dict())
    m.sm.process_vote(p.proposal_id, "node_8000", "accept")
    m.sm.process_vote(p.proposal_id, "node_8001", "accept")
    assert m.bc.get_pending_transactions() == []
