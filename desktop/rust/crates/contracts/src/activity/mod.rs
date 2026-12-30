//! What a learner does with the activities of a lesson: the deeds, what is saved
//! of them, and what the tutor hears.

mod action;
pub mod diagram;
pub mod keep;
pub mod message;
pub mod practice;
pub mod quiz;
pub mod simulation;
pub mod work;

pub use action::*;
pub use quiz::{ExamRun, QuizRun};
pub use simulation::SimulationRun;
pub use work::{Delivery, Receipt, ReceiptState, Refusal, Work};
