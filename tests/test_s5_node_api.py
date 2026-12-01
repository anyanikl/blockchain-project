import copy
from types import SimpleNamespace

import pytest

import node
from core.block import Block
from core.blockchain import Blockchain
from network.errors import ErrorCode, ERROR_HTTP_STATUS
from sync.consensus import ConsensusManager
from sync.event_log import EventLog
from sync.peer_registry import PeerRegistry, Peer
from sync.sync_manager import SyncManager

LEADER_URL = "http://127.0.0.1:8000"
P1 = "http://127.0.0.1:8001"
P2 = "http://127.0.0.1:8002"


class FakeCluster:
    def __init__(self):
        self.statuses = {}
        self.forward_result = {"success": True, "status_code": 201, "response": {}}
        self.proposal_replies = lambda proposal: []
        self.forwarded = []
        self.proposals_sent = []
        self.commits = []
        self.votes = []


def fake_network_class(cluster):
    class FakeNodeNetwork:
        def __init__(self, peers):
            self.peers = peers

        def get_peer_status(self, url):
            return cluster.statuses.get(url, {"error": "unreachable"})

        def forward_transaction(self, leader_url, tx_data):
            cluster.forwarded.append((leader_url, tx_data))
            return cluster.forward_result

        def broadcast_proposal(self, proposal_data):
            cluster.proposals_sent.append(proposal_data)
            return cluster.proposal_replies(proposal_data)

        def broadcast_commit(self, proposal_id, block_data):
            cluster.commits.append((proposal_id, block_data))
            return []

        def send_vote(self, leader_url, proposal_id, voter_id, vote, reason=None):
            cluster.votes.append((leader_url, proposal_id, voter_id, vote, reason))
            return {"success": True}

    return FakeNodeNetwork


@pytest.fixture
def make_node(tmp_path, monkeypatch, build_chain):
    def _make(leader=False, port=None):
        port = port or (8000 if leader else 8001)
        node_id = f"node_{port}"
        peer_urls = [f"http://127.0.0.1:{p}" for p in (8000, 8001, 8002) if p != port]
        cluster = FakeCluster()
        net_cls = fake_network_class(cluster)
        bc = build_chain(node_id, node_id=node_id)
        bc.peers = []
        registry = PeerRegistry(str(tmp_path / f"peers_{port}.json"))
        for url in peer_urls:
            registry.add_peer(Peer(f"node_{url[-4:]}", url, status="online"))
        log = EventLog()
        cm = ConsensusManager(node_id, is_leader=leader, data_dir=str(tmp_path))
        sm = SyncManager(registry, log, net_cls([]), bc, node_id, consensus_manager=cm)
        patched = dict(blockchain=bc, node_id=node_id, peers=peer_urls, peer_registry=registry,
                       event_log=log, consensus_manager=cm, sync_manager=sm,
                       is_leader=leader, NodeNetwork=net_cls)
        for name, value in patched.items():
            monkeypatch.setattr(node, name, value, raising=False)
        node._leader_cache.update({"url": "", "expires_at": 0})
        client = node.app.test_client()
        client.environ_base["HTTP_X_REGISTRAR_TOKEN"] = "demo-registrar-token"
        return SimpleNamespace(client=client, cluster=cluster, bc=bc, cm=cm,
                               log=log, sm=sm, node_id=node_id, leader_url=LEADER_URL)

    return _make


def tx_body(**kw):
    body = {"land_id": "land-1", "owner": "Ivanov", "address": "Lenina 1", "area_sqm": 100.0}
    body.update(kw)
    return body


def reply(url, vote):
    if vote is None:
        return {"peer": url, "status_code": None, "response": "timeout", "success": False}
    return {"peer": url, "status_code": 200, "response": {"vote": vote}, "success": True}


def set_replies(n, vote1, vote2):
    n.cluster.proposal_replies = lambda proposal: [reply(P1, vote1), reply(P2, vote2)]


def leader_with_tx(make_node, make_tx_obj):
    n = make_node(leader=True)
    n.bc.add_transaction(make_tx_obj())
    return n


def assert_error(resp, code):
    assert resp.status_code == ERROR_HTTP_STATUS.get(code, 400)
    assert resp.get_json()["error_code"] == code


def proposal_payload(block_dict, pid="prop-1", leader_id="node_8000"):
    return {"proposal_id": pid, "block_data": block_dict, "leader_id": leader_id}


def pending_block(n, next_block):
    return next_block(n.bc, status="pending").to_dict()


#GET /status

def test_status_reports_leader_role(make_node):
    resp = make_node(leader=True).client.get("/status")
    body = resp.get_json()
    assert resp.status_code == 200
    assert body["is_leader"] is True and body["role"] == "leader"


def test_status_reports_follower_role(make_node):
    body = make_node(leader=False).client.get("/status").get_json()
    assert body["is_leader"] is False and body["role"] == "follower"


#пересылка транзакций лидеру

def test_leader_keeps_transaction_in_own_mempool(make_node):
    n = make_node(leader=True)
    resp = n.client.post("/transactions", json=tx_body())
    assert resp.status_code == 201
    assert len(n.bc.get_pending_transactions()) == 1
    assert n.cluster.forwarded == []


def test_follower_rejects_transaction_when_leader_is_down(make_node):
    n = make_node(leader=False)
    resp = n.client.post("/transactions", json=tx_body())
    assert_error(resp, ErrorCode.LEADER_UNAVAILABLE)
    assert n.cluster.forwarded == []
    assert n.bc.get_pending_transactions() == []


def test_follower_reports_failed_forwarding(make_node):
    n = make_node(leader=False)
    n.cluster.statuses[LEADER_URL] = {"is_leader": True}
    n.cluster.forward_result = {"success": False, "status_code": None, "response": "timeout"}
    resp = n.client.post("/transactions", json=tx_body())
    assert_error(resp, ErrorCode.LEADER_UNAVAILABLE)


def test_transaction_without_required_fields_is_rejected(make_node):
    resp = make_node(leader=True).client.post("/transactions", json={})
    assert_error(resp, ErrorCode.MISSING_FIELDS)


#создание блока только лидером

def test_follower_cannot_create_block(make_node, make_tx_obj):
    n = make_node(leader=False)
    n.bc.add_transaction(make_tx_obj())
    resp = n.client.post("/mine")
    assert_error(resp, ErrorCode.NOT_A_LEADER)
    assert n.cm.get_pending_proposals() == []
    assert len(n.bc.chain) == 1


def test_leader_votes_for_own_proposal_and_sends_it(make_node, make_tx_obj):
    n = leader_with_tx(make_node, make_tx_obj)
    n.client.post("/mine")
    sent = n.cluster.proposals_sent[0]
    assert sent["votes"] == {"node_8000": "accept"}
    assert sent["leader_id"] == "node_8000"


#кворум на стороне лидера

def test_both_followers_accept_block_is_committed(make_node, make_tx_obj):
    n = leader_with_tx(make_node, make_tx_obj)
    set_replies(n, "accept", "accept")
    resp = n.client.post("/mine")
    assert resp.status_code == 201
    assert len(n.bc.chain) == 2 and n.bc.chain[-1].status == "confirmed"
    assert len(n.cluster.commits) == 1
    assert n.cluster.commits[0][1]["hash"] == n.bc.chain[-1].hash


def test_block_is_committed_when_one_follower_is_down(make_node, make_tx_obj):
    n = leader_with_tx(make_node, make_tx_obj)
    set_replies(n, None, "accept")
    n.client.post("/mine")
    assert len(n.bc.chain) == 2
    assert len(n.cluster.commits) == 1


def test_block_is_committed_when_one_follower_rejects_and_one_accepts(make_node, make_tx_obj):
    n = leader_with_tx(make_node, make_tx_obj)
    set_replies(n, "reject", "accept")
    n.client.post("/mine")
    assert len(n.bc.chain) == 2
    assert len(n.cluster.commits) == 1


def test_no_block_when_both_followers_are_down(make_node, make_tx_obj):
    n = leader_with_tx(make_node, make_tx_obj)
    set_replies(n, None, None)
    n.client.post("/mine")
    assert len(n.bc.chain) == 1
    assert n.cluster.commits == []
    assert len(n.cm.get_pending_proposals()) == 1


def test_no_block_when_both_followers_reject(make_node, make_tx_obj):
    n = leader_with_tx(make_node, make_tx_obj)
    set_replies(n, "reject", "reject")
    n.client.post("/mine")
    assert len(n.bc.chain) == 1
    assert n.cluster.commits == []


def test_followers_voting_through_vote_endpoint_leads_to_commit(make_node, make_tx_obj):
    n = leader_with_tx(make_node, make_tx_obj)

    def replies(proposal):
        out = []
        for url, voter in ((P1, "node_8001"), (P2, "node_8002")):
            n.client.post(f"/proposals/{proposal['proposal_id']}/vote",
                          json={"voter_id": voter, "vote": "accept"})
            out.append(reply(url, "accept"))
        return out

    n.cluster.proposal_replies = replies
    n.client.post("/mine")
    assert len(n.bc.chain) == 2
    assert n.cluster.commits
    assert n.cluster.commits[0][1]["hash"] == n.bc.chain[-1].hash


def test_vote_endpoint_reaching_quorum_adds_block_and_sends_commit(make_node, make_tx_obj):
    n = leader_with_tx(make_node, make_tx_obj)
    pid = n.client.post("/mine").get_json()["proposal_id"]
    resp = n.client.post(f"/proposals/{pid}/vote", json={"voter_id": "node_8001", "vote": "accept"})
    assert resp.status_code == 200
    assert len(n.bc.chain) == 2
    assert len(n.cluster.commits) == 1


def test_vote_endpoint_is_leader_only(make_node):
    resp = make_node(leader=False).client.post(
        "/proposals/p1/vote", json={"voter_id": "node_8002", "vote": "accept"})
    assert_error(resp, ErrorCode.NOT_A_LEADER)


def test_follower_does_not_add_block_before_commit(make_node, next_block):
    n = make_node(leader=False)
    n.client.post("/proposals", json=proposal_payload(pending_block(n, next_block)))
    assert len(n.bc.chain) == 1


def test_follower_rejects_tampered_block_with_reason(make_node, next_block):
    n = make_node(leader=False)
    block = copy.deepcopy(pending_block(n, next_block))
    block["transactions"][0]["land_id"] = "ПОДМЕНА"
    body = n.client.post("/proposals", json=proposal_payload(block)).get_json()
    assert body["vote"] == "reject" and body["reason"] == "BLOCK_HASH_MISMATCH"
    assert n.cluster.votes[0][3:] == ("reject", "BLOCK_HASH_MISMATCH")


def test_follower_rejects_block_not_linked_to_chain(make_node, make_tx):
    n = make_node(leader=False)
    block = Block(index=1, timestamp=1792000100, transactions=[make_tx()],
                  previous_hash="f" * 64, status="pending")
    body = n.client.post("/proposals", json=proposal_payload(block.to_dict())).get_json()
    assert body["vote"] == "reject" and body["reason"] == "PREV_HASH_MISMATCH"


def test_follower_rejects_second_block_for_same_position(make_node, add_block, make_tx):
    n = make_node(leader=False)
    add_block(n.bc)
    other = Block(index=1, timestamp=1792000100, transactions=[make_tx()],
                  previous_hash=n.bc.chain[0].hash, status="pending")
    body = n.client.post("/proposals", json=proposal_payload(other.to_dict())).get_json()
    assert body["vote"] == "reject"
    assert body["reason"] == ErrorCode.DUPLICATE_BLOCK_POSITION
    assert len(n.bc.chain) == 2


def test_follower_does_not_vote_twice_for_same_proposal(make_node, next_block):
    n = make_node(leader=False)
    payload = proposal_payload(pending_block(n, next_block))
    n.client.post("/proposals", json=payload)
    resp = n.client.post("/proposals", json=payload)
    assert_error(resp, ErrorCode.PROPOSAL_ALREADY_VOTED)
    assert len(n.cluster.votes) == 1


def test_proposal_without_required_fields_is_rejected(make_node):
    resp = make_node(leader=False).client.post("/proposals", json={"proposal_id": "p1"})
    assert_error(resp, ErrorCode.MISSING_FIELDS)


# участник: commit

def test_commit_adds_block_to_follower_chain(make_node, build_chain, next_block):
    n = make_node(leader=False)
    block = next_block(build_chain("leader_src"), status="pending").to_dict()
    resp = n.client.post("/proposals/prop-1/commit", json={"block_data": block})
    assert resp.status_code == 200
    assert len(n.bc.chain) == 2
    assert n.bc.chain[-1].hash == block["hash"] and n.bc.chain[-1].status == "confirmed"
    assert n.bc.is_valid().is_valid
    assert len(Blockchain(storage_path=n.bc.storage.file_path).chain) == 2


def test_commit_after_proposal_clears_pending_state(make_node, next_block):
    n = make_node(leader=False)
    block = pending_block(n, next_block)
    n.client.post("/proposals", json=proposal_payload(block))
    n.client.post("/proposals/prop-1/commit", json={"block_data": block})
    assert len(n.bc.chain) == 2
    assert n.cm.get_pending_proposals() == []


def test_commit_with_tampered_block_is_rejected(make_node, next_block):
    n = make_node(leader=False)
    block = copy.deepcopy(pending_block(n, next_block))
    block["transactions"][0]["land_id"] = "ПОДМЕНА"
    resp = n.client.post("/proposals/prop-1/commit", json={"block_data": block})
    assert_error(resp, "BLOCK_HASH_MISMATCH")
    assert len(n.bc.chain) == 1


def test_commit_without_block_data_is_rejected(make_node):
    resp = make_node(leader=False).client.post("/proposals/prop-1/commit", json={})
    assert_error(resp, ErrorCode.MISSING_FIELDS)
