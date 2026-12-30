use super::*;
use crate::{
    rules::{content::text_key, misprint::Mark},
    screen::demos,
};

fn correct(board: &Board) -> Move {
    match board {
        Board::Wire(game) if game.phase == trace::Phase::Play => {
            let next = game.circuit.nodes.iter().find(|node| node.step == Some(game.wired.len())).unwrap();
            Move::Wire(next.id)
        }
        Board::Press(game) if game.phase == misprint::Phase::Edition => game
            .paper
            .iter()
            .find(|line| line.mark == Mark::Open && line.is_misprint)
            .map_or(Move::Feed, |line| Move::Strike(line.key)),
        Board::Press(game) if game.phase == misprint::Phase::Proof => Move::Mark(game.proof.as_ref().unwrap().wrong),
        Board::Book(game, _) if !game.sure => Move::Sure,
        Board::Book(game, selected) => {
            let bite = target(game, *selected).unwrap();
            let answer = text_key(&game.card(bite).answer);
            let slip = game.hand.iter().find(|slip| text_key(&slip.text) == answer).unwrap();
            Move::Mend(slip.key, bite.key)
        }
        _ => Move::Next,
    }
}

#[test]
fn every_starter_topic_plays_through_to_a_win() {
    let topics = demos();
    assert!(!topics.is_empty());
    for topic in topics {
        for game in GameId::ALL {
            let mut round = Round::new(game, topic.clone(), 37).unwrap();
            assert!(round.summary().quit);
            for _ in 0..200 {
                if round.done() {
                    break;
                }
                round.act(correct(&round.board)).unwrap();
            }
            let result = round.summary();
            assert!(result.won && !result.quit, "{game:?} on {}", topic.title);
            assert!(result.score > 0 && result.answers().of > 0);
            assert_eq!(result.answers().right, result.answers().of);
            assert_eq!(result.game, game);
        }
    }
}

#[test]
fn a_bad_wire_costs_one_fuse_even_if_picked_twice() {
    let mut round = Round::new(GameId::Trace, demos()[0].clone(), 91).unwrap();
    let Board::Wire(game) = &round.board else { unreachable!() };
    let wrong = game
        .circuit
        .nodes
        .iter()
        .find(|node| !game.wired.contains(&node.id) && node.step != Some(game.wired.len()))
        .unwrap();
    let pick = Move::Wire(wrong.id);
    let lives = game.fuses;
    assert_eq!(round.act(pick).unwrap().0, "arcade.trace.fuse");
    assert!(round.act(pick).is_none());
    assert_eq!(round.hud().1.lives, lives - 1);
}
