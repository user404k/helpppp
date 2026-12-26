-- Seed RNSIT / VTU 2022 Scheme 3rd Semester Reference Question Banks (BCS301-BCS306A)
-- Labelled clearly as Reference Banks compiled from the VTU 2022 syllabus;
-- students can also upload official RNSIT autonomous / IAT PDFs for 1:1 paper matching.

INSERT OR IGNORE INTO library_items
  (id, kind, title, level, institution, branch, semester, subject, exam_year, extracted_text, questions_json, topics_json, r2_key, file_name, file_size, page_count)
VALUES
  (
    'seed-rnsit-bcs301-2024',
    'pyq',
    'BCS301 Maths for CS — Reference Bank (VTU 2022 / RNSIT Sem 3)',
    'Undergraduate',
    'RNSIT / VTU',
    'CSE',
    'Sem 3',
    'Mathematics for Computer Science (BCS301 / Maths)',
    'Ref 2024',
    '1. Find the constant c, mean, and variance for a given discrete or continuous random variable probability distribution.
2. Explain and solve numerical problems on Binomial, Poisson, and Normal distributions including fitting a distribution.
3. Given a discrete joint probability distribution table, compute marginal distributions, covariance, and correlation coefficient.
4. Verify whether a transition probability matrix is regular and find the fixed/steady-state probability vector of the Markov chain.
5. Explain Type-I error, Type-II error, standard error, and level of significance in hypothesis testing.
6. Apply the large-sample Z-test for testing a single mean and the difference between two means or proportions.
7. Solve small-sample problems using Student t-test for mean and difference of means.
8. Perform a Chi-square test for goodness of fit and for independence of attributes from a contingency table.
9. Explain the three basic principles of experimental design: replication, randomization, and local control.
10. Construct an ANOVA table and test significance for a Completely Randomized Design (CRD) and Randomized Block Design (RBD).',
    '["Find the constant c, mean, and variance for a given discrete or continuous random variable probability distribution.","Explain and solve numerical problems on Binomial, Poisson, and Normal distributions including fitting a distribution.","Given a discrete joint probability distribution table, compute marginal distributions, covariance, and correlation coefficient.","Verify whether a transition probability matrix is regular and find the fixed/steady-state probability vector of the Markov chain.","Explain Type-I error, Type-II error, standard error, and level of significance in hypothesis testing.","Apply the large-sample Z-test for testing a single mean and the difference between two means or proportions.","Solve small-sample problems using Student t-test for mean and difference of means.","Perform a Chi-square test for goodness of fit and for independence of attributes from a contingency table.","Explain the three basic principles of experimental design: replication, randomization, and local control.","Construct an ANOVA table and test significance for a Completely Randomized Design (CRD) and Randomized Block Design (RBD)."]',
    '["Probability Distributions","Markov Chains","Z-Test","t-Test & Chi-Square","ANOVA CRD/RBD"]',
    NULL, '', 0, 0
  ),
  (
    'seed-rnsit-bcs302-2024',
    'pyq',
    'BCS302 Logic Design & CO (DDCO) — Reference Bank (VTU 2022 / RNSIT Sem 3)',
    'Undergraduate',
    'RNSIT / VTU',
    'CSE',
    'Sem 3',
    'Digital Design & Computer Organization / Logic Design (BCS302 / LD / DDCO)',
    'Ref 2024',
    '1. Simplify a 4-variable Boolean function using K-Map (with don''t-care conditions) and realize using basic/NAND gates.
2. Design a Full Adder / Full Subtractor and implement a Boolean function using a Multiplexer (MUX) and 3:8 Decoder.
3. Design a BCD to Excess-3 code converter with truth table, K-Map simplification, and logic diagram.
4. Differentiate between latches and flip-flops. Explain SR, D, JK, and T flip-flops and the master-slave JK flip-flop.
5. Explain IEEE floating-point representation and fixed-point binary arithmetic operations.
6. Explain basic operational concepts of a computer, connection between processor and memory, and single-bus structures.
7. Compare Big-Endian and Little-Endian byte assignments with memory address examples.
8. Explain 1-address, 2-address, and 3-address instruction formats and major addressing modes with examples.
9. Explain interrupt hardware, enabling/disabling interrupts, and handling multiple interrupt requests.
10. Explain Direct Memory Access (DMA) and compare centralized vs distributed bus arbitration.
11. Explain cache memory mapping techniques: Direct, Associative, and Set-Associative mapping.
12. Write the complete control sequence for executing ADD (R3), R1 on a single-bus CPU datapath.
13. Compare hardwired control unit vs microprogrammed control unit.
14. Explain instruction pipelining, pipeline performance, data/structural/control hazards, and branch penalty handling.',
    '["Simplify a 4-variable Boolean function using K-Map (with don''t-care conditions) and realize using basic/NAND gates.","Design a Full Adder / Full Subtractor and implement a Boolean function using a Multiplexer (MUX) and 3:8 Decoder.","Design a BCD to Excess-3 code converter with truth table, K-Map simplification, and logic diagram.","Differentiate between latches and flip-flops. Explain SR, D, JK, and T flip-flops and the master-slave JK flip-flop.","Explain IEEE floating-point representation and fixed-point binary arithmetic operations.","Explain basic operational concepts of a computer, connection between processor and memory, and single-bus structures.","Compare Big-Endian and Little-Endian byte assignments with memory address examples.","Explain 1-address, 2-address, and 3-address instruction formats and major addressing modes with examples.","Explain interrupt hardware, enabling/disabling interrupts, and handling multiple interrupt requests.","Explain Direct Memory Access (DMA) and compare centralized vs distributed bus arbitration.","Explain cache memory mapping techniques: Direct, Associative, and Set-Associative mapping.","Write the complete control sequence for executing ADD (R3), R1 on a single-bus CPU datapath.","Compare hardwired control unit vs microprogrammed control unit.","Explain instruction pipelining, pipeline performance, data/structural/control hazards, and branch penalty handling."]',
    '["K-Maps","MUX & Decoders","Flip-Flops","Addressing Modes","DMA & Cache","Pipelining"]',
    NULL, '', 0, 0
  ),
  (
    'seed-rnsit-bcs303-2024',
    'pyq',
    'BCS303 Operating Systems — Reference Bank (VTU 2022 / RNSIT Sem 3)',
    'Undergraduate',
    'RNSIT / VTU',
    'CSE',
    'Sem 3',
    'Operating Systems (BCS303 / OS)',
    'Ref 2024',
    '1. Define Operating System and explain user view vs system view and OS roles as resource allocator and control program.
2. What are system calls? Explain categories of system calls and dual-mode operation (User mode vs Kernel mode).
3. Draw and explain the process state transition diagram and Process Control Block (PCB) fields.
4. Compare Inter-Process Communication (IPC) via Shared Memory vs Message Passing and explain multithreading models.
5. Calculate average waiting time and turnaround time using FCFS, SJF (preemptive/non-preemptive), Priority, and Round Robin scheduling.
6. State the Critical-Section problem requirements and explain Peterson''s solution and hardware TestAndSet/CompareAndSwap.
7. Define Semaphores and solve the Bounded-Buffer, Readers-Writers, or Dining-Philosophers problem.
8. State the four necessary Coffman conditions for deadlock and explain Resource Allocation Graph (RAG).
9. Explain Deadlock avoidance using Banker''s Algorithm and determine whether a given system state is safe.
10. Differentiate between internal and external fragmentation, paging, and segmentation with hardware support.
11. Explain virtual memory, demand paging, thrashing, and compute page faults for FIFO, Optimal, and LRU replacement algorithms.
12. Explain contiguous, linked, and indexed file allocation methods and tree-structured directories.
13. Compute total head movement using FCFS, SSTF, SCAN, C-SCAN, LOOK, and C-LOOK disk scheduling algorithms.',
    '["Define Operating System and explain user view vs system view and OS roles as resource allocator and control program.","What are system calls? Explain categories of system calls and dual-mode operation (User mode vs Kernel mode).","Draw and explain the process state transition diagram and Process Control Block (PCB) fields.","Compare Inter-Process Communication (IPC) via Shared Memory vs Message Passing and explain multithreading models.","Calculate average waiting time and turnaround time using FCFS, SJF (preemptive/non-preemptive), Priority, and Round Robin scheduling.","State the Critical-Section problem requirements and explain Peterson''s solution and hardware TestAndSet/CompareAndSwap.","Define Semaphores and solve the Bounded-Buffer, Readers-Writers, or Dining-Philosophers problem.","State the four necessary Coffman conditions for deadlock and explain Resource Allocation Graph (RAG).","Explain Deadlock avoidance using Banker''s Algorithm and determine whether a given system state is safe.","Differentiate between internal and external fragmentation, paging, and segmentation with hardware support.","Explain virtual memory, demand paging, thrashing, and compute page faults for FIFO, Optimal, and LRU replacement algorithms.","Explain contiguous, linked, and indexed file allocation methods and tree-structured directories.","Compute total head movement using FCFS, SSTF, SCAN, C-SCAN, LOOK, and C-LOOK disk scheduling algorithms."]',
    '["System Calls","CPU Scheduling","Synchronization","Deadlocks & Banker","Paging & LRU","Disk Scheduling"]',
    NULL, '', 0, 0
  ),
  (
    'seed-rnsit-bcs304-2024',
    'pyq',
    'BCS304 Data Structures — Reference Bank (VTU 2022 / RNSIT Sem 3)',
    'Undergraduate',
    'RNSIT / VTU',
    'CSE',
    'Sem 3',
    'Data Structures and Applications (BCS304 / DS)',
    'Ref 2024',
    '1. Classify data structures (primitive/non-primitive, linear/non-linear) and explain fundamental operations.
2. Explain dynamic memory allocation functions in C: malloc(), calloc(), realloc(), and free().
3. Differentiate between structures and unions and explain self-referential structures with an example.
4. Define a Sparse Matrix, write its triplet representation, and explain fast transpose.
5. Explain the Knuth-Morris-Pratt (KMP) pattern matching algorithm with a worked example.
6. Define Stack ADT and write C functions for Infix to Postfix conversion and Postfix expression evaluation.
7. Explain recursion and write recursive C functions for Tower of Hanoi, GCD, factorial, and Fibonacci series.
8. Explain Circular Queues and how they overcome linear queue limitations; define Priority Queue and Deque.
9. Write C routines for insertion, deletion, and display in a Singly Linked List (SLL) and Doubly Linked List (DLL).
10. Explain polynomial representation and addition using linked lists.
11. Write recursive algorithms for Binary Tree traversals (Inorder, Preorder, Postorder) and prove n0 = n2 + 1.
12. Define Binary Search Tree (BST), construct a BST from a given sequence, and write insert/search/delete routines.
13. Explain Adjacency Matrix and Adjacency List representations and trace BFS and DFS graph traversals.
14. Explain Insertion Sort and Radix Sort with examples and time complexities.
15. Explain Hashing, hash functions, and collision resolution (Linear Probing, Quadratic Probing, Double Hashing, Chaining).',
    '["Classify data structures (primitive/non-primitive, linear/non-linear) and explain fundamental operations.","Explain dynamic memory allocation functions in C: malloc(), calloc(), realloc(), and free().","Differentiate between structures and unions and explain self-referential structures with an example.","Define a Sparse Matrix, write its triplet representation, and explain fast transpose.","Explain the Knuth-Morris-Pratt (KMP) pattern matching algorithm with a worked example.","Define Stack ADT and write C functions for Infix to Postfix conversion and Postfix expression evaluation.","Explain recursion and write recursive C functions for Tower of Hanoi, GCD, factorial, and Fibonacci series.","Explain Circular Queues and how they overcome linear queue limitations; define Priority Queue and Deque.","Write C routines for insertion, deletion, and display in a Singly Linked List (SLL) and Doubly Linked List (DLL).","Explain polynomial representation and addition using linked lists.","Write recursive algorithms for Binary Tree traversals (Inorder, Preorder, Postorder) and prove n0 = n2 + 1.","Define Binary Search Tree (BST), construct a BST from a given sequence, and write insert/search/delete routines.","Explain Adjacency Matrix and Adjacency List representations and trace BFS and DFS graph traversals.","Explain Insertion Sort and Radix Sort with examples and time complexities.","Explain Hashing, hash functions, and collision resolution (Linear Probing, Quadratic Probing, Double Hashing, Chaining)."]',
    '["Dynamic Memory & Sparse Matrix","Stacks & Postfix","Linked Lists","Trees & BST","Graphs & Hashing"]',
    NULL, '', 0, 0
  ),
  (
    'seed-rnsit-bcs306a-2024',
    'pyq',
    'BCS306A OOP with Java — Reference Bank (VTU 2022 / RNSIT Sem 3)',
    'Undergraduate',
    'RNSIT / VTU',
    'CSE',
    'Sem 3',
    'Object Oriented Programming with Java (BCS306A / Java)',
    'Ref 2024',
    '1. Explain the core OOP principles in Java: Encapsulation, Inheritance, and Polymorphism with examples.
2. Explain the meaning of every keyword in public static void main(String[] args).
3. Explain primitive data types, automatic type conversion, promotion rules, and explicit type casting in Java.
4. Write a Java program for Matrix Addition using 2D arrays.
5. What is a constructor? Explain default, parameterized, and copy constructors plus constructor/method overloading.
6. Explain Java access specifiers (private, default, protected, public) and their visibility table.
7. Differentiate between call by value and passing object references in Java with code examples.
8. Explain the significance of static variables, static methods, static blocks, and garbage collection.
9. Explain single-level, multilevel, and hierarchical inheritance and compare Method Overloading vs Method Overriding.
10. Explain the uses of the super keyword and Dynamic Method Dispatch (runtime polymorphism) with code.
11. Define abstract classes vs interfaces and show how interfaces achieve multiple inheritance in Java.
12. Explain how to create and import user-defined packages in Java.
13. Explain Java exception handling keywords (try, catch, throw, throws, finally), nested try blocks, and custom exceptions.
14. Explain the Java thread lifecycle and compare extending Thread class vs implementing Runnable interface.
15. Explain thread synchronization and inter-thread communication using wait(), notify(), and notifyAll().
16. Write short notes on autoboxing/unboxing, type wrapper classes, and enumerations (enum) in Java.',
    '["Explain the core OOP principles in Java: Encapsulation, Inheritance, and Polymorphism with examples.","Explain the meaning of every keyword in public static void main(String[] args).","Explain primitive data types, automatic type conversion, promotion rules, and explicit type casting in Java.","Write a Java program for Matrix Addition using 2D arrays.","What is a constructor? Explain default, parameterized, and copy constructors plus constructor/method overloading.","Explain Java access specifiers (private, default, protected, public) and their visibility table.","Differentiate between call by value and passing object references in Java with code examples.","Explain the significance of static variables, static methods, static blocks, and garbage collection.","Explain single-level, multilevel, and hierarchical inheritance and compare Method Overloading vs Method Overriding.","Explain the uses of the super keyword and Dynamic Method Dispatch (runtime polymorphism) with code.","Define abstract classes vs interfaces and show how interfaces achieve multiple inheritance in Java.","Explain how to create and import user-defined packages in Java.","Explain Java exception handling keywords (try, catch, throw, throws, finally), nested try blocks, and custom exceptions.","Explain the Java thread lifecycle and compare extending Thread class vs implementing Runnable interface.","Explain thread synchronization and inter-thread communication using wait(), notify(), and notifyAll().","Write short notes on autoboxing/unboxing, type wrapper classes, and enumerations (enum) in Java."]',
    '["OOP & Java Basics","Constructors & Static","Inheritance & Interfaces","Packages & Exceptions","Multithreading"]',
    NULL, '', 0, 0
  );
